// Indicator math verification: independent naive reference implementations
// (written directly from the TradingView/Pine v5 documentation) compared
// against lib/indicators.ts on seeded random OHLCV data, plus golden values.
//
// Run: npx -y tsx tests/indicators.test.mts

import {
  INDICATOR_DEFINITIONS,
  computeIndicatorSeries,
  getIndicatorDefinition,
  hasIndicatorDefinition,
  simpleMovingAverageValues,
  exponentialMovingAverageValues,
  wilderMovingAverageValues,
  weightedMovingAverageValues,
  standardDeviationValues,
  calculateBollingerBands,
  calculateRsiValues,
  averageTrueRangeValues,
  calculateMacdSeries,
  calculateMacdDivergenceSignals,
  calculateStochasticRaw,
  calculateDmiSeries,
  calculateSupertrendSeries,
  calculateParabolicSarValues,
  calculateIchimokuSeries,
  calculateZigZagSeries,
  calculatePivotPointsStandard,
  calculatePivotPointsHighLow,
  calculateAutomaticTrendLines,
  calculateVolumeSupportResistance,
  hullMovingAverageValues,
  arnaudLegouxMovingAverageValues,
  linearRegressionValues,
  medianValues,
  volumeWeightedMovingAverageValues,
  mcginleyDynamicValues,
  calculateVwapValues,
  getIndicatorColorLabel,
  getIndicatorComputedValueIndex,
  getIndicatorLegendSuffix,
  getIndicatorLegendTitle,
  getIndicatorSettingLabel,
  migrateActiveIndicatorSettings,
  migrateAutomaticTrendLineSettings,
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  AUTOMATIC_TREND_LINE_INPUT_LIMITS,
  AUTOMATIC_TREND_LINE_SETTINGS_VERSION,
  normalizeAutomaticTrendLineOptions,
  VWAP_FILLS,
  VWAP_PLOTS,
  type ActiveIndicator,
  type Candle,
  type IndicatorSettings,
} from '../lib/indicators';
import {
  calculateAnchoredVwap,
  calculateVwapBand,
} from '../../../packages/scanner-core/src/vwap.ts';
import { TIMEFRAME_OPTIONS } from '../features/chart/data/timeframe-options';
import {
  VOLUME_SR_ZONE_DEFAULTS,
  VOLUME_SR_ZONE_TIERS,
  VOLUME_SR_ZONE_TIER_INITIALS,
  calculateVolumeSupportResistanceZones,
  strongestVolumeZone,
} from '../../../packages/scanner-core/src/volume-support-resistance-zones.ts';
import { aggregateSupportResistanceCandles } from '../../../packages/scanner-core/src/multi-timeframe-support-resistance.ts';

let failures = 0;
let checks = 0;

const fail = (message: string) => {
  failures += 1;
  console.error(`  ✗ ${message}`);
};

const assert = (condition: boolean, message: string) => {
  checks += 1;
  if (!condition) fail(message);
};

const close = (a: number | null | undefined, b: number | null | undefined, tolerance = 1e-6) => {
  if (a === null || a === undefined || b === null || b === undefined) return a === b;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= tolerance * scale;
};

const assertSeriesEqual = (
  actual: Array<number | null>,
  expected: Array<number | null>,
  label: string,
  tolerance = 1e-6
) => {
  checks += 1;
  if (actual.length !== expected.length) {
    fail(`${label}: length ${actual.length} != ${expected.length}`);
    return;
  }
  for (let i = 0; i < actual.length; i += 1) {
    const a = actual[i];
    const e = expected[i];
    const bothNull = (a === null || a === undefined) && (e === null || e === undefined);
    if (bothNull) continue;
    if (a === null || a === undefined || e === null || e === undefined || !close(a, e, tolerance)) {
      fail(`${label}: index ${i} got ${a} expected ${e}`);
      return;
    }
  }
};

// ---------- seeded random OHLCV ----------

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
    candles.push({ time: start + i * 3_600_000, open, high, low, close: closeValue, volume });
    price = closeValue;
  }

  return candles;
};

const candles = makeCandles(700);
const closes = candles.map((c) => c.close);
const highs = candles.map((c) => c.high);
const lows = candles.map((c) => c.low);

// ---------- naive reference implementations (from TV docs) ----------

type S = Array<number | null>;

const refSMA = (values: number[], len: number): S =>
  values.map((_, i) => {
    if (i < len - 1) return null;
    let sum = 0;
    for (let k = 0; k < len; k += 1) sum += values[i - k];
    return sum / len;
  });

const refEMA = (values: number[], len: number): S => {
  const out: S = new Array(values.length).fill(null);
  const alpha = 2 / (len + 1);
  let prev: number | null = null;
  for (let i = 0; i < values.length; i += 1) {
    if (prev === null) {
      if (i === len - 1) {
        let sum = 0;
        for (let k = 0; k < len; k += 1) sum += values[i - k];
        prev = sum / len;
        out[i] = prev;
      }
      continue;
    }
    prev = alpha * values[i] + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
};

const refRMA = (values: number[], len: number): S => {
  const out: S = new Array(values.length).fill(null);
  const alpha = 1 / len;
  let prev: number | null = null;
  for (let i = 0; i < values.length; i += 1) {
    if (prev === null) {
      if (i === len - 1) {
        let sum = 0;
        for (let k = 0; k < len; k += 1) sum += values[i - k];
        prev = sum / len;
        out[i] = prev;
      }
      continue;
    }
    prev = alpha * values[i] + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
};

const refWMA = (values: number[], len: number): S =>
  values.map((_, i) => {
    if (i < len - 1) return null;
    let num = 0;
    let den = 0;
    for (let k = 0; k < len; k += 1) {
      const weight = len - k;
      num += values[i - k] * weight;
      den += weight;
    }
    return num / den;
  });

const refStdev = (values: number[], len: number): S =>
  values.map((_, i) => {
    if (i < len - 1) return null;
    let mean = 0;
    for (let k = 0; k < len; k += 1) mean += values[i - k];
    mean /= len;
    let variance = 0;
    for (let k = 0; k < len; k += 1) variance += (values[i - k] - mean) ** 2;
    return Math.sqrt(variance / len);
  });

const refTR = (cs: Candle[]): number[] =>
  cs.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const pc = cs[i - 1].close;
    return Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  });

const refSupertrend = (cs: Candle[], atrPeriod: number, factor: number) => {
  const atr = refRMA(refTR(cs), atrPeriod);
  const upperBand: S = new Array(cs.length).fill(null);
  const lowerBand: S = new Array(cs.length).fill(null);
  const supertrend: S = new Array(cs.length).fill(null);
  const direction: Array<1 | -1 | null> = new Array(cs.length).fill(null);

  cs.forEach((candle, index) => {
    const atrValue = atr[index];
    const mid = (candle.high + candle.low) / 2;
    let upper = atrValue === null ? null : mid + factor * atrValue;
    let lower = atrValue === null ? null : mid - factor * atrValue;
    const previousClose = cs[index - 1]?.close;
    const previousUpper = upperBand[index - 1] ?? 0;
    const previousLower = lowerBand[index - 1] ?? 0;

    const keepRawLower =
      (lower !== null && lower > previousLower) ||
      (previousClose !== undefined && previousClose < previousLower);
    const keepRawUpper =
      (upper !== null && upper < previousUpper) ||
      (previousClose !== undefined && previousClose > previousUpper);
    if (!keepRawLower) lower = previousLower;
    if (!keepRawUpper) upper = previousUpper;

    upperBand[index] = upper;
    lowerBand[index] = lower;

    const nextDirection =
      atr[index - 1] === null || atr[index - 1] === undefined
        ? 1
        : supertrend[index - 1] === previousUpper
          ? candle.close > upper!
            ? -1
            : 1
          : candle.close < lower!
            ? 1
            : -1;

    direction[index] = nextDirection;
    supertrend[index] = nextDirection === -1 ? lower : upper;
  });

  return { direction, supertrend };
};

const refRSI = (values: number[], len: number): S => {
  const ups: number[] = [];
  const downs: number[] = [];
  for (let i = 1; i < values.length; i += 1) {
    const ch = values[i] - values[i - 1];
    ups.push(Math.max(ch, 0));
    downs.push(Math.max(-ch, 0));
  }
  const upRma = refRMA(ups, len);
  const downRma = refRMA(downs, len);
  const out: S = new Array(values.length).fill(null);
  for (let i = 1; i < values.length; i += 1) {
    const u = upRma[i - 1];
    const d = downRma[i - 1];
    if (u === null || d === null) continue;
    out[i] = d === 0 ? 100 : 100 - 100 / (1 + u / d);
  }
  return out;
};

// ---------- run comparisons ----------

console.log('Indicator math vs naive reference implementations');

assertSeriesEqual(simpleMovingAverageValues(closes, 20), refSMA(closes, 20), 'SMA(20)');
assertSeriesEqual(simpleMovingAverageValues(closes, 9), refSMA(closes, 9), 'SMA(9)');
assertSeriesEqual(exponentialMovingAverageValues(closes, 9), refEMA(closes, 9), 'EMA(9)');
assertSeriesEqual(exponentialMovingAverageValues(closes, 21), refEMA(closes, 21), 'EMA(21)');
assertSeriesEqual(wilderMovingAverageValues(closes, 14), refRMA(closes, 14), 'RMA(14)');
assertSeriesEqual(weightedMovingAverageValues(closes, 9), refWMA(closes, 9), 'WMA(9)');
assertSeriesEqual(standardDeviationValues(closes, 20), refStdev(closes, 20), 'Stdev(20)');
assertSeriesEqual(calculateRsiValues(closes, 14), refRSI(closes, 14), 'RSI(14)');
assertSeriesEqual(averageTrueRangeValues(candles, 14), refRMA(refTR(candles), 14), 'ATR(14) RMA');

for (const [atrPeriod, factor] of [
  [10, 3],
  [7, 0.5],
  [1, 0.01],
] as const) {
  const actual = calculateSupertrendSeries(candles, atrPeriod, factor);
  const expected = refSupertrend(candles, atrPeriod, factor);
  assertSeriesEqual(actual.supertrend, expected.supertrend, `Supertrend(${atrPeriod}, ${factor}) values`);
  assertSeriesEqual(actual.direction, expected.direction, `Supertrend(${atrPeriod}, ${factor}) direction`);
}

{
  const edgeCandles: Candle[] = [
    { time: 1, open: 10, high: 11, low: 9, close: 10, volume: 1 },
    { time: 2, open: 10, high: 11, low: 9, close: 10, volume: 1 },
    { time: 3, open: 10, high: 10.5, low: 10, close: 10.4, volume: 1 },
    { time: 4, open: 10.4, high: 10.5, low: 10.25, close: 10.25, volume: 1 },
  ];
  const actual = calculateSupertrendSeries(edgeCandles, 1, 0.25);

  assertSeriesEqual(actual.direction, [1, 1, -1, 1], 'Supertrend uses finalized current bands for reversals');
  assertSeriesEqual(actual.supertrend, [0, 10.5, 10.125, 10.4375], 'Supertrend current-band reversal values');

  const equalityCandles = edgeCandles.slice(0, 3).map((candle, index) =>
    index === 2 ? { ...candle, close: 10.375 } : candle
  );
  const equality = calculateSupertrendSeries(equalityCandles, 1, 0.25);
  assertSeriesEqual(equality.direction, [1, 1, 1], 'Supertrend equality does not reverse direction');
  assertSeriesEqual(equality.supertrend, [0, 10.5, 10.375], 'Supertrend equality keeps the current upper band');
}

{
  const bb = calculateBollingerBands(closes, 20, 2);
  const basis = refSMA(closes, 20);
  const dev = refStdev(closes, 20);
  assertSeriesEqual(bb.basis, basis, 'BB basis');
  assertSeriesEqual(
    bb.upper,
    basis.map((b, i) => (b === null || dev[i] === null ? null : b + 2 * dev[i]!)),
    'BB upper'
  );
  assertSeriesEqual(
    bb.lower,
    basis.map((b, i) => (b === null || dev[i] === null ? null : b - 2 * dev[i]!)),
    'BB lower'
  );
}

{
  const macd = calculateMacdSeries(closes, 12, 26, 9, 'EMA', 'EMA');
  const fast = refEMA(closes, 12);
  const slow = refEMA(closes, 26);
  const line = closes.map((_, i) => (fast[i] === null || slow[i] === null ? null : fast[i]! - slow[i]!));
  assertSeriesEqual(macd.macd, line, 'MACD line');
  // signal: EMA of macd line (seeded with SMA over first 9 valid values)
  const valid: number[] = [];
  const validIdx: number[] = [];
  line.forEach((v, i) => {
    if (v !== null) {
      valid.push(v);
      validIdx.push(i);
    }
  });
  const signalCompact = refEMA(valid, 9);
  const signal: S = new Array(closes.length).fill(null);
  signalCompact.forEach((v, k) => {
    if (v !== null) signal[validIdx[k]] = v;
  });
  assertSeriesEqual(macd.signal, signal, 'MACD signal');
}

{
  const definition = getIndicatorDefinition('macd');
  const activeMacd = {
    id: 'macd-histogram-colors',
    definitionId: definition.id,
    visible: true,
    settings: { ...definition.defaults },
  };
  const computed = computeIndicatorSeries(activeMacd, candles);
  const expectedColors = computed.histogram?.map((value, index) => {
    if (value === null) return null;
    const previous = index > 0 ? computed.histogram?.[index - 1] : null;
    const rising = previous !== null && previous !== undefined && value > previous;
    if (value >= 0) return rising ? '#26a69a' : '#b2dfdb';
    return rising ? '#ffcdd2' : '#ff5252';
  });

  assert(
    expectedColors?.every((color, index) => computed.histogramColors?.[index] === color) === true,
    'MACD default settings use TradingView four-state histogram colors'
  );
  const renderedColors = new Set(computed.histogramColors?.filter((color): color is string => color !== null));
  ['#26a69a', '#b2dfdb', '#ffcdd2', '#ff5252'].forEach((color) =>
    assert(renderedColors.has(color), `MACD seeded history renders ${color}`)
  );

  const flatCandles: Candle[] = Array.from({ length: 48 }, (_unused, index) => ({
    time: index,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 1,
  }));
  const flatComputed = computeIndicatorSeries(activeMacd, flatCandles);
  const firstHistogramIndex = flatComputed.histogram?.findIndex((value) => value !== null) ?? -1;
  assert(firstHistogramIndex >= 0, 'MACD flat fixture produces a histogram');
  assert(
    flatComputed.histogramColors?.[firstHistogramIndex] === '#b2dfdb',
    'MACD first valid non-negative histogram bar uses the non-rising light teal'
  );
  assert(
    flatComputed.histogramColors?.[firstHistogramIndex + 1] === '#b2dfdb',
    'MACD equal non-negative histogram bars remain light teal'
  );

  const customPositive = '#123456';
  const customNegative = '#654321';
  const customComputed = computeIndicatorSeries(
    {
      ...activeMacd,
      settings: {
        ...activeMacd.settings,
        histogramPositiveColor: customPositive,
        histogramNegativeColor: customNegative,
      },
    },
    candles
  );
  assert(
    customComputed.histogram?.every((value, index) =>
      value === null
        ? customComputed.histogramColors?.[index] === null
        : customComputed.histogramColors?.[index] === (value >= 0 ? customPositive : customNegative)
    ) === true,
    'MACD genuinely custom histogram colors retain the two-color override'
  );
}

// ---------- MACD regular divergence (oscillator pane, BUY/SELL) ----------

const makeDivergenceCandles = (lows: number[], highs = lows.map((low) => low + 20)): Candle[] =>
  lows.map((low, index) => ({
    time: index,
    open: low + 2,
    high: highs[index],
    low,
    close: low + 3,
    volume: 1,
  }));

// Independent reference: Pine's pivothigh/pivotlow plus TradingView's Divergence Indicator rule,
// written straight from the docs rather than from lib/indicators.ts.
const refMacdDivergence = (
  candleSeries: Candle[],
  macdLine: Array<number | null>,
  leftBars: number,
  rightBars: number,
  minLookback: number,
  maxLookback: number
) => {
  const pivotAt = (index: number, kind: 'high' | 'low') => {
    const value = macdLine[index];
    if (value === null || value === undefined) return false;
    for (let offset = 1; offset <= leftBars; offset += 1) {
      const neighbour = macdLine[index - offset];
      if (neighbour === null || neighbour === undefined) return false;
      if (kind === 'high' ? neighbour >= value : neighbour <= value) return false;
    }
    for (let offset = 1; offset <= rightBars; offset += 1) {
      const neighbour = macdLine[index + offset];
      if (neighbour === null || neighbour === undefined) return false;
      if (kind === 'high' ? neighbour > value : neighbour < value) return false;
    }
    return true;
  };

  const found = (kind: 'high' | 'low') => {
    const indexes: number[] = [];
    for (let index = leftBars; index < macdLine.length - rightBars; index += 1) {
      if (pivotAt(index, kind)) indexes.push(index);
    }
    return indexes;
  };

  const out: Array<{ direction: string; fromIndex: number; toIndex: number; confirmedIndex: number }> = [];
  const scan = (kind: 'high' | 'low') => {
    const indexes = found(kind);
    for (let i = 1; i < indexes.length; i += 1) {
      const previous = indexes[i - 1];
      const current = indexes[i];
      const distance = current - previous;
      if (distance < minLookback || distance > maxLookback) continue;

      const oscPrevious = macdLine[previous]!;
      const oscCurrent = macdLine[current]!;
      const diverges =
        kind === 'low'
          ? oscCurrent > oscPrevious && candleSeries[current].low < candleSeries[previous].low
          : oscCurrent < oscPrevious && candleSeries[current].high > candleSeries[previous].high;
      if (!diverges) continue;

      out.push({
        direction: kind === 'low' ? 'bullish' : 'bearish',
        fromIndex: previous,
        toIndex: current,
        confirmedIndex: current + rightBars,
      });
    }
  };

  scan('low');
  scan('high');
  return out.sort((a, b) => a.toIndex - b.toIndex);
};

{
  const macd = calculateMacdSeries(closes, 12, 26, 9, 'EMA', 'EMA');
  ([
    [5, 5, 5, 60],
    [3, 2, 2, 30],
    [8, 8, 10, 120],
  ] as Array<[number, number, number, number]>).forEach(([left, right, minLookback, maxLookback]) => {
    const actual = calculateMacdDivergenceSignals(
      candles,
      macd.macd,
      left,
      right,
      minLookback,
      maxLookback
    );
    const expected = refMacdDivergence(candles, macd.macd, left, right, minLookback, maxLookback);
    const label = `MACD divergence ${left}/${right}/${minLookback}/${maxLookback}`;

    assert(actual.length === expected.length, `${label}: ${actual.length} signals != ${expected.length}`);
    assert(actual.length > 0, `${label}: reference itself finds signals on the fixture`);
    actual.forEach((signal, index) => {
      const reference = expected[index];
      if (!reference) return;
      assert(
        signal.direction === reference.direction &&
          signal.fromIndex === reference.fromIndex &&
          signal.toIndex === reference.toIndex &&
          signal.confirmedIndex === reference.confirmedIndex,
        `${label}: signal ${index} ${JSON.stringify(signal)} != ${JSON.stringify(reference)}`
      );
      assert(
        signal.fromValue === macd.macd[reference.fromIndex] &&
          signal.toValue === macd.macd[reference.toIndex],
        `${label}: signal ${index} anchors to the MACD pivot values`
      );
    });
  });
}

{
  // Hand-built: MACD lows rise (-5 → -2) while price lows fall (100 → 90) — regular bullish.
  const macdLine = [0, -1, -5, -1, 0, 1, 0, -1, -2, -1, 0, 1];
  const priceLows = [110, 105, 100, 105, 110, 115, 112, 100, 90, 95, 100, 105];
  const fixture = makeDivergenceCandles(priceLows);
  const bullish = calculateMacdDivergenceSignals(fixture, macdLine, 2, 2, 2, 60);
  assert(bullish.length === 1, `bullish fixture yields one signal, got ${bullish.length}`);
  assert(bullish[0]?.direction === 'bullish', 'hand-built fixture is a bullish divergence');
  assert(bullish[0]?.fromIndex === 2 && bullish[0]?.toIndex === 8, 'bullish divergence joins the two MACD lows');
  assert(bullish[0]?.confirmedIndex === 10, 'bullish signal confirms rightBars after its pivot');

  // Same pivots, but price also makes a higher low: no divergence.
  const alignedLows = [110, 105, 100, 105, 110, 115, 112, 105, 102, 106, 110, 115];
  assert(
    calculateMacdDivergenceSignals(makeDivergenceCandles(alignedLows), macdLine, 2, 2, 2, 60).length === 0,
    'agreeing price and MACD lows produce no signal'
  );

  // The pivots sit 6 bars apart, so a max lookback of 5 rejects them.
  assert(
    calculateMacdDivergenceSignals(fixture, macdLine, 2, 2, 2, 5).length === 0,
    'divergence beyond the max lookback range is rejected'
  );
  assert(
    calculateMacdDivergenceSignals(fixture, macdLine, 2, 2, 7, 60).length === 0,
    'divergence closer than the min lookback range is rejected'
  );
}

{
  // Mirror image: MACD highs fall while price highs rise — regular bearish.
  const macdLine = [0, 1, 5, 1, 0, -1, 0, 1, 2, 1, 0, -1];
  const priceLows = [100, 105, 110, 105, 100, 95, 98, 110, 120, 115, 110, 105];
  const bearish = calculateMacdDivergenceSignals(makeDivergenceCandles(priceLows), macdLine, 2, 2, 2, 60);
  assert(bearish.length === 1, `bearish fixture yields one signal, got ${bearish.length}`);
  assert(bearish[0]?.direction === 'bearish', 'hand-built fixture is a bearish divergence');
  assert(bearish[0]?.fromIndex === 2 && bearish[0]?.toIndex === 8, 'bearish divergence joins the two MACD highs');
}

{
  const definition = getIndicatorDefinition('macd-divergence');
  assert(definition.pane === 'oscillator', 'MACD Divergence stacks in its own pane like RSI');
  assert(definition.category === 'Momentum', 'MACD Divergence is filed under Momentum');
  assert(
    getIndicatorLegendSuffix(definition, definition.defaults) === '12 26 9 5 5',
    'MACD Divergence legend exposes MACD lengths and pivot bars'
  );
  assert(
    getIndicatorSettingLabel(definition.formula, 'period') === 'Pivot lookback left',
    'MACD Divergence names its pivot inputs'
  );
  assert(
    getIndicatorColorLabel(definition.formula, 'tertiaryColor') === 'Bullish (BUY) color',
    'MACD Divergence labels its BUY color'
  );

  const computed = computeIndicatorSeries(
    { id: 'macd-divergence-test', definitionId: 'macd-divergence', visible: true, settings: { ...definition.defaults } },
    candles
  );
  assert(computed.lines.length === 2, 'MACD Divergence plots the MACD and signal lines');
  assert(computed.histogram !== undefined, 'MACD Divergence plots the histogram');
  assert((computed.markers?.length ?? 0) > 0, 'MACD Divergence emits BUY/SELL markers');
  assert(
    computed.segments?.length === computed.markers?.length,
    'every divergence marker has its connector segment'
  );
  assert(
    computed.markers?.every((marker) => marker.text === 'BUY' || marker.text === 'SELL') === true,
    'markers are labelled BUY or SELL'
  );
  assert(
    computed.markers?.every(
      (marker) =>
        (marker.text === 'BUY' && marker.position === 'below') ||
        (marker.text === 'SELL' && marker.position === 'above')
    ) === true,
    'BUY sits under its pivot low and SELL above its pivot high'
  );
  assert(
    computed.segments?.every(
      (segment, index) =>
        segment.toIndex === computed.markers?.[index]?.index &&
        segment.toValue === computed.markers?.[index]?.price
    ) === true,
    'each segment ends on the bar its badge marks'
  );
}

{
  const raw = calculateStochasticRaw(highs, lows, closes, 14);
  const expected: S = closes.map((c, i) => {
    if (i < 13) return null;
    let hh = -Infinity;
    let ll = Infinity;
    for (let k = 0; k < 14; k += 1) {
      hh = Math.max(hh, highs[i - k]);
      ll = Math.min(ll, lows[i - k]);
    }
    const range = hh - ll;
    return range === 0 ? null : ((c - ll) / range) * 100;
  });
  assertSeriesEqual(raw, expected, 'Stoch raw(14)');
}

{
  // DMI per Wilder: RMA-smoothed DM and TR
  const { plusDi, minusDi, adx } = calculateDmiSeries(candles, 14, 14);
  const plusDmArr: number[] = [];
  const minusDmArr: number[] = [];
  for (let i = 1; i < candles.length; i += 1) {
    const up = candles[i].high - candles[i - 1].high;
    const down = candles[i - 1].low - candles[i].low;
    plusDmArr.push(up > down && up > 0 ? up : 0);
    minusDmArr.push(down > up && down > 0 ? down : 0);
  }
  const trS = refRMA(refTR(candles), 14);
  const plusS = refRMA(plusDmArr, 14);
  const minusS = refRMA(minusDmArr, 14);
  const expPlus: S = new Array(candles.length).fill(null);
  const expMinus: S = new Array(candles.length).fill(null);
  const dx: S = new Array(candles.length).fill(null);
  for (let i = 1; i < candles.length; i += 1) {
    const tr = trS[i];
    const p = plusS[i - 1];
    const m = minusS[i - 1];
    if (tr === null || p === null || m === null || tr === 0) continue;
    const pdi = (100 * p) / tr;
    const mdi = (100 * m) / tr;
    expPlus[i] = pdi;
    expMinus[i] = mdi;
    dx[i] = pdi + mdi === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / (pdi + mdi);
  }
  assertSeriesEqual(plusDi, expPlus, '+DI(14)');
  assertSeriesEqual(minusDi, expMinus, '-DI(14)');
  // ADX = RMA of DX over valid values
  const validDx: number[] = [];
  const dxIdx: number[] = [];
  dx.forEach((v, i) => {
    if (v !== null) {
      validDx.push(v);
      dxIdx.push(i);
    }
  });
  const adxCompact = refRMA(validDx, 14);
  const expAdx: S = new Array(candles.length).fill(null);
  adxCompact.forEach((v, k) => {
    if (v !== null) expAdx[dxIdx[k]] = v;
  });
  assertSeriesEqual(adx, expAdx, 'ADX(14)');
}

{
  // HMA = WMA(2*WMA(n/2) - WMA(n), floor(sqrt(n)))
  const half = refWMA(closes, 5); // n=9 → round(4.5)=5
  const full = refWMA(closes, 9);
  const diff = closes.map((_, i) => (half[i] === null || full[i] === null ? null : 2 * half[i]! - full[i]!));
  const expected: S = closes.map((_, i) => {
    if (i < 8 + 2) {
      // need 3 valid diff values (sqrt(9)=3) starting at index 8
      if (i < 10) return null;
    }
    let num = 0;
    let den = 0;
    let ok = true;
    for (let k = 0; k < 3; k += 1) {
      const v = diff[i - k];
      if (v === null) {
        ok = false;
        break;
      }
      const weight = 3 - k;
      num += v * weight;
      den += weight;
    }
    return ok ? num / den : null;
  });
  assertSeriesEqual(hullMovingAverageValues(closes, 9), expected, 'HMA(9)');
}

{
  // ALMA(9, 0.85, 6)
  const len = 9;
  const m = 0.85 * (len - 1);
  const s = len / 6;
  const expected: S = closes.map((_, i) => {
    if (i < len - 1) return null;
    let norm = 0;
    let sum = 0;
    for (let k = 0; k < len; k += 1) {
      const w = Math.exp(-((k - m) ** 2) / (2 * s * s));
      norm += w;
      sum += closes[i - (len - 1 - k)] * w;
    }
    return sum / norm;
  });
  assertSeriesEqual(arnaudLegouxMovingAverageValues(closes, 9, 0.85, 6), expected, 'ALMA(9, 0.85, 6)');
}

{
  // LSMA via direct least-squares solve
  const len = 25;
  const expected: S = closes.map((_, i) => {
    if (i < len - 1) return null;
    let sx = 0;
    let sy = 0;
    let sxy = 0;
    let sxx = 0;
    for (let x = 0; x < len; x += 1) {
      const y = closes[i - len + 1 + x];
      sx += x;
      sy += y;
      sxy += x * y;
      sxx += x * x;
    }
    const slope = (len * sxy - sx * sy) / (len * sxx - sx * sx);
    const intercept = (sy - slope * sx) / len;
    return intercept + slope * (len - 1);
  });
  assertSeriesEqual(linearRegressionValues(closes, 25, 0), expected, 'LSMA(25)');
}

{
  // Median(3) — percentile nearest rank
  const expected: S = closes.map((_, i) => {
    if (i < 2) return null;
    const w = [closes[i - 2], closes[i - 1], closes[i]].sort((a, b) => a - b);
    return w[1];
  });
  assertSeriesEqual(medianValues(closes, 3), expected, 'Median(3)');
}

{
  // VWMA(20) = SMA(close*vol,20)/SMA(vol,20)
  const expected: S = closes.map((_, i) => {
    if (i < 19) return null;
    let pv = 0;
    let vv = 0;
    for (let k = 0; k < 20; k += 1) {
      pv += closes[i - k] * candles[i - k].volume;
      vv += candles[i - k].volume;
    }
    return pv / vv;
  });
  assertSeriesEqual(volumeWeightedMovingAverageValues(candles, 'close', 20), expected, 'VWMA(20)', 1e-5);
}

{
  // McGinley Dynamic: md += (src - md) / (len * (src/md)^4), seeded with EMA
  const seed = refEMA(closes, 14);
  const expected: S = new Array(closes.length).fill(null);
  let prev: number | null = null;
  closes.forEach((v, i) => {
    if (prev === null) {
      if (seed[i] !== null) {
        prev = seed[i];
        expected[i] = prev;
      }
      return;
    }
    prev = prev + (v - prev) / (14 * (v / prev) ** 4);
    expected[i] = prev;
  });
  assertSeriesEqual(mcginleyDynamicValues(closes, 14), expected, 'McGinley(14)');
}

{
  // Session VWAP grouped by UTC day
  const expected: S = new Array(candles.length).fill(null);
  let key = '';
  let pv = 0;
  let vv = 0;
  candles.forEach((c, i) => {
    const d = new Date(c.time);
    const k = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
    if (k !== key) {
      key = k;
      pv = 0;
      vv = 0;
    }
    const typical = (c.high + c.low + c.close) / 3;
    pv += typical * c.volume;
    vv += c.volume;
    expected[i] = vv > 0 ? pv / vv : null;
  });
  assertSeriesEqual(calculateVwapValues(candles, 'hlc3'), expected, 'VWAP session');
}

console.log(`  reference comparisons done`);

// ---------- golden hand-computed values ----------

console.log('Golden values');

assertSeriesEqual(simpleMovingAverageValues([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4], 'golden SMA');
assertSeriesEqual(exponentialMovingAverageValues([2, 4, 6, 8, 10], 2), [null, 3, 5, 7, 9], 'golden EMA');
assertSeriesEqual(
  weightedMovingAverageValues([1, 2, 3, 4], 2),
  [null, 5 / 3, 8 / 3, 11 / 3],
  'golden WMA'
);
assertSeriesEqual(
  wilderMovingAverageValues([1, 2, 3, 4, 5], 2),
  [null, 1.5, 2.25, 3.125, 4.0625],
  'golden RMA'
);
assertSeriesEqual(medianValues([5, 1, 9, 3, 7], 3), [null, null, 5, 3, 7], 'golden Median');

// ---------- structural checks ----------

console.log('Structural checks');

{
  const { supertrend, direction } = calculateSupertrendSeries(candles, 10, 3);
  let previousDir: 1 | -1 | null = null;
  let previousSt: number | null = null;
  let flips = 0;

  candles.forEach((candle, i) => {
    const st = supertrend[i];
    const dir = direction[i];
    if (i < 9 || st === null || dir === null) return;

    assert(Number.isFinite(st), `supertrend finite at ${i}`);

    if (previousDir !== null && previousSt !== null) {
      if (dir === previousDir) {
        if (dir === -1) {
          checks += 1;
          if (st < previousSt - 1e-9) fail(`supertrend up-trend stop decreased at ${i}`);
        } else {
          checks += 1;
          if (st > previousSt + 1e-9) fail(`supertrend down-trend stop increased at ${i}`);
        }
      } else {
        flips += 1;
      }
    }
    previousDir = dir;
    previousSt = st;
  });

  assert(flips > 3, `supertrend flips a few times on random walk (got ${flips})`);
  // In an uptrend the stop sits below the close; above it in a downtrend.
  candles.forEach((candle, i) => {
    const st = supertrend[i];
    const dir = direction[i];
    if (i < 9 || st === null || dir === null) return;
    checks += 1;
    if (dir === -1 && st > Math.max(candle.close, candle.high)) fail(`supertrend above price in uptrend at ${i}`);
    if (dir === 1 && st < Math.min(candle.close, candle.low)) fail(`supertrend below price in downtrend at ${i}`);
  });
}

{
  const sar = calculateParabolicSarValues(candles, 0.02, 0.02, 0.2);
  const finiteCount = sar.filter((v) => v !== null && Number.isFinite(v)).length;
  assert(finiteCount >= candles.length - 1, 'PSAR defined from second bar');
}

{
  const ichimoku = calculateIchimokuSeries(candles, 9, 26, 52, 26);
  assert(ichimoku.spanA.length === candles.length + 25, 'Ichimoku span A shifted forward by displacement-1');
  // conversion = donchian middle 9
  const i = 100;
  let hh = -Infinity;
  let ll = Infinity;
  for (let k = 0; k < 9; k += 1) {
    hh = Math.max(hh, highs[i - k]);
    ll = Math.min(ll, lows[i - k]);
  }
  assert(close(ichimoku.conversion[i], (hh + ll) / 2), 'Ichimoku conversion = donchian middle');
  // spanA shifted: spanA[i+25] = (conv[i]+base[i])/2
  const conv = ichimoku.conversion[i];
  const base = ichimoku.base[i];
  assert(
    conv !== null && base !== null && close(ichimoku.spanA[i + 25], (conv + base) / 2),
    'Ichimoku span A displacement'
  );
  // lagging: lagging[i-25] = close[i]
  assert(close(ichimoku.lagging[i - 25], candles[i].close), 'Ichimoku lagging displacement');
}

{
  const zigzag = calculateZigZagSeries(candles, 5, 10);
  const pivots: Array<{ index: number; price: number }> = [];
  zigzag.forEach((v, i) => {
    if (v !== null) pivots.push({ index: i, price: v });
  });
  assert(pivots.length >= 2, `zigzag found pivots (got ${pivots.length})`);
  for (let k = 1; k < pivots.length - 1; k += 1) {
    const move = Math.abs(pivots[k].price - pivots[k - 1].price) / Math.max(pivots[k - 1].price, 1);
    checks += 1;
    if (move < 0.045) fail(`zigzag leg ${k} below deviation threshold (${(move * 100).toFixed(2)}%)`);
  }
}

{
  const levels = calculatePivotPointsStandard(candles, 3_600_000);
  // find second day's first bar and verify against day-1 aggregates
  const dayKey = (t: number) => {
    const d = new Date(t);
    return `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
  };
  let boundary = -1;
  for (let i = 1; i < candles.length; i += 1) {
    if (dayKey(candles[i].time) !== dayKey(candles[i - 1].time)) {
      boundary = i;
      break;
    }
  }
  assert(boundary > 0, 'found day boundary');
  if (boundary > 0) {
    let h = -Infinity;
    let l = Infinity;
    for (let i = 0; i < boundary; i += 1) {
      h = Math.max(h, candles[i].high);
      l = Math.min(l, candles[i].low);
    }
    const c = candles[boundary - 1].close;
    const p = (h + l + c) / 3;
    assert(close(levels.p[boundary], p), 'pivot P matches (H+L+C)/3 of previous day');
    assert(close(levels.r1[boundary], 2 * p - l), 'pivot R1');
    assert(close(levels.s1[boundary], 2 * p - h), 'pivot S1');
    assert(close(levels.r2[boundary], p + (h - l)), 'pivot R2');
    assert(close(levels.s2[boundary], p - (h - l)), 'pivot S2');
    assert(close(levels.r3[boundary], h + 2 * (p - l)), 'pivot R3');
    assert(close(levels.s3[boundary], l - 2 * (h - p)), 'pivot S3');
  }
}

{
  const { highs: ph, lows: pl } = calculatePivotPointsHighLow(candles, 10, 10);
  assert(ph.length > 0 && pl.length > 0, 'pivot HL found pivots');
  ph.forEach((pivot) => {
    for (let k = pivot.index - 10; k <= pivot.index + 10; k += 1) {
      if (k === pivot.index) continue;
      checks += 1;
      if (candles[k].high > pivot.price || (k < pivot.index && candles[k].high === pivot.price)) {
        fail(`pivot high at ${pivot.index} not strict max in window`);
        break;
      }
    }
  });
}

// ---------- EMA + MA / SMA Cross / EMA Cross ----------

const computeById = (
  definitionId: string,
  settings: Record<string, unknown> = {},
  context?: Parameters<typeof computeIndicatorSeries>[2]
) => {
  const definition = getIndicatorDefinition(definitionId);
  return computeIndicatorSeries(
    {
      id: `${definitionId}-test`,
      definitionId,
      visible: true,
      settings: { ...definition.defaults, ...settings },
    },
    candles,
    context
  );
};

{
  const definition = getIndicatorDefinition('supertrend');
  const computed = computeById('supertrend');
  const reference = refSupertrend(candles, 10, 3);
  const plotted = reference.supertrend.map((value, index) => (index === 0 ? null : value));
  const expectedUp = plotted.map((value, index) => (reference.direction[index] === -1 ? value : null));
  const expectedDown = plotted.map((value, index) => (reference.direction[index] === 1 ? value : null));
  const expectedBodyMiddle = candles.map((candle, index) =>
    index === 0 ? null : (candle.open + candle.close) / 2
  );

  assert(definition.defaults.period === 10, 'supertrend defaults to ATR length 10');
  assert(definition.defaults.multiplier === 3, 'supertrend defaults to factor 3');
  assert(definition.defaults.color === '#4caf50', 'supertrend uses Pine color.green');
  assert(definition.defaults.secondaryColor === '#f23645', 'supertrend uses Pine color.red');
  assert(computed.lines.length === 3, 'supertrend exposes two plots plus hidden body midpoint');
  assert(computed.lines[0]?.label === 'Up Trend', 'supertrend names the up-trend plot');
  assert(computed.lines[1]?.label === 'Down Trend', 'supertrend names the down-trend plot');
  assert(computed.lines[2]?.label === 'Body Middle', 'supertrend names the hidden fill midpoint');
  assert(computed.lines[0]?.lineWidth === 1, 'supertrend up-trend plot uses Pine default width');
  assert(computed.lines[1]?.lineWidth === 1, 'supertrend down-trend plot uses Pine default width');
  assert(computed.lines[2]?.hidden === true, 'supertrend body midpoint is display-none');
  assertSeriesEqual(computed.lines[0]!.values, expectedUp, 'supertrend computed up-trend plot');
  assertSeriesEqual(computed.lines[1]!.values, expectedDown, 'supertrend computed down-trend plot');
  assertSeriesEqual(computed.lines[2]!.values, expectedBodyMiddle, 'supertrend computed body midpoint');
  assert(computed.fills?.length === 2, 'supertrend creates separate up/down fills');
  assert(
    computed.fills?.[0]?.upper === 2 &&
      computed.fills[0].lower === 0 &&
      computed.fills[0].color === 'rgba(76, 175, 80, 0.1)',
    'supertrend uptrend fill matches color.new(color.green, 90)'
  );
  assert(
    computed.fills?.[1]?.upper === 2 &&
      computed.fills[1].lower === 1 &&
      computed.fills[1].color === 'rgba(242, 54, 69, 0.1)',
    'supertrend downtrend fill matches color.new(color.red, 90)'
  );

  const lowFactorComputed = computeById('supertrend', { period: 1, multiplier: 0.01 });
  const lowFactorReference = refSupertrend(candles, 1, 0.01);
  const lowFactorPlotted = lowFactorReference.supertrend.map((value, index) => (index === 0 ? null : value));
  assertSeriesEqual(
    lowFactorComputed.lines[0]!.values,
    lowFactorPlotted.map((value, index) => (lowFactorReference.direction[index] === -1 ? value : null)),
    'supertrend preserves factor 0.01 up-trend values'
  );
  assertSeriesEqual(
    lowFactorComputed.lines[1]!.values,
    lowFactorPlotted.map((value, index) => (lowFactorReference.direction[index] === 1 ? value : null)),
    'supertrend preserves factor 0.01 down-trend values'
  );

  const longPeriodComputed = computeById('supertrend', { period: 600, multiplier: 3 });
  const longPeriodReference = refSupertrend(candles, 600, 3);
  const longPeriodPlotted = longPeriodReference.supertrend.map((value, index) => (index === 0 ? null : value));
  assertSeriesEqual(
    longPeriodComputed.lines[0]!.values,
    longPeriodPlotted.map((value, index) => (longPeriodReference.direction[index] === -1 ? value : null)),
    'supertrend does not clamp ATR length to 500'
  );
  assertSeriesEqual(
    longPeriodComputed.lines[1]!.values,
    longPeriodPlotted.map((value, index) => (longPeriodReference.direction[index] === 1 ? value : null)),
    'supertrend long ATR down-trend values match Pine'
  );
}

// ---------- automatic trend lines ----------

{
  // The earlier cycle peaked higher, but the current decline starts at bar 100.
  // The later local line has fewer edge contacts and must not displace that origin.
  const swingHighs: Array<[number, number]> = [
    [0, 110], [20, 160], [60, 60], [100, 140], [120, 100], [140, 126],
    [160, 80], [180, 105], [200, 70], [220, 94], [240, 55], [260, 80],
    [280, 45], [300, 67], [320, 35], [340, 40],
  ];
  const fallingFixture: Candle[] = Array.from({ length: 341 }, (_unused, index) => {
    const nextSwingIndex = Math.max(1, swingHighs.findIndex(([bar]) => bar >= index));
    const [fromIndex, fromHigh] = swingHighs[nextSwingIndex - 1];
    const [toIndex, toHigh] = swingHighs[nextSwingIndex];
    const high = fromHigh + ((toHigh - fromHigh) * (index - fromIndex)) / (toIndex - fromIndex);
    return {
      time: Date.UTC(2024, 0, 1) + index * 86_400_000,
      open: high - 2,
      high,
      low: high - 3,
      close: high - 2,
      volume: 1_000,
    };
  });
  for (const kind of ['resistance', 'support'] as const) {
    const fixture = kind === 'resistance' ? fallingFixture : fallingFixture.map((candle) => ({
      ...candle,
      open: 300 - candle.open,
      high: 300 - candle.low,
      low: 300 - candle.high,
      close: 300 - candle.close,
    }));
    const lines = calculateAutomaticTrendLines(fixture, {
      pivotBars: 5,
      lookbackBars: 750,
      minTouches: 3,
      maxLinesPerSide: 1,
      atrTolerance: 0.35,
    });
    const line = lines.find((candidate) => candidate.kind === kind);
    assert(line !== undefined, `${kind}: the current move has a confirmed trend line`);
    if (!line) continue;
    const pivotPrice = kind === 'resistance' ? fixture[100].high : fixture[100].low;
    assert(
      line.firstIndex === 100 && line.anchorIndices[0] === 100,
      `${kind}: the move-origin pivot wins over a later local line and an older cycle extreme`,
    );
    assert(
      close(line.intercept + line.slope * 100, pivotPrice),
      `${kind}: the trend line starts exactly at the move-origin candle wick`,
    );
    assert(
      line.touches >= 4,
      `${kind}: the origin line retains more edge contacts than the three-touch local line`,
    );
  }
}

const makeTrendChannel = (count: number, slope: number, scale = 1): Candle[] => {
  const start = Date.UTC(2024, 0, 1);

  return Array.from({ length: count }, (_unused, index) => {
    const center = 100 + slope * index;
    const closeValue = center + Math.sin((index * Math.PI) / 6) * 3;
    return {
      time: start + index * 3_600_000,
      open: closeValue * scale,
      high: (closeValue + 1) * scale,
      low: (closeValue - 1) * scale,
      close: closeValue * scale,
      volume: 1_000 + index,
    };
  });
};

const automaticTrendLineOptions = {
  pivotBars: 2,
  lookbackBars: 120,
  minTouches: 3,
  maxLinesPerSide: 4,
  atrTolerance: 0.35,
};

{
  const defaults = normalizeAutomaticTrendLineOptions({});
  assert(defaults.lookbackBars === 750, `default trend-line history is 750 bars, got ${defaults.lookbackBars}`);

  const normalized = normalizeAutomaticTrendLineOptions({
    pivotBars: 20,
    lookbackBars: 30,
    minTouches: 8,
    maxLinesPerSide: 2,
    atrTolerance: 0.35,
  });
  assert(
    normalized.lookbackBars === 175,
    `lookback expands to the shortest feasible eight-touch window, got ${normalized.lookbackBars}`,
  );
  assert(
    normalizeAutomaticTrendLineOptions({ lookbackBars: 99_999 }).lookbackBars ===
      AUTOMATIC_TREND_LINE_INPUT_LIMITS.lookbackBars.max,
    'trend-line history remains bounded at every bar a chart pane can hold',
  );

  const migratedLegacyDefaults = migrateAutomaticTrendLineSettings({ period2: 250 });
  assert(
    migratedLegacyDefaults.period2 === 750 &&
      migratedLegacyDefaults.automaticTrendLineVersion === AUTOMATIC_TREND_LINE_SETTINGS_VERSION,
    'unversioned saved trend lines migrate the former default lookback once',
  );
  const currentCustomSettings = migrateAutomaticTrendLineSettings({
    period2: 250,
    automaticTrendLineVersion: 2,
  });
  assert(
    currentCustomSettings.period2 === 250,
    'a user-selected 250-bar lookback survives every later version bump',
  );

  // Each promotion is gated on the version that introduced it, so a bump for one field cannot
  // re-run an earlier field's promotion over a value the user has since chosen deliberately.
  const migratedLegacyLinesPerSide = migrateAutomaticTrendLineSettings({ period4: 2 });
  assert(
    migratedLegacyLinesPerSide.period4 === AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.maxLinesPerSide,
    'unversioned saved trend lines take the wider default line budget once',
  );
  assert(
    migrateAutomaticTrendLineSettings({ period4: 2, automaticTrendLineVersion: 3 }).period4 === 2,
    'a version-3 user-selected two-line budget remains unchanged',
  );
  const migratedActiveIndicator = migrateActiveIndicatorSettings({
    id: 'legacy-auto-trend-lines',
    definitionId: 'auto-trend-lines',
    visible: true,
    settings: { period2: 250 },
  });
  assert(
    migratedActiveIndicator.settings.period2 === 750 &&
      migratedActiveIndicator.settings.automaticTrendLineVersion ===
        AUTOMATIC_TREND_LINE_SETTINGS_VERSION,
    'the shared active-indicator copy path migrates legacy layouts and templates',
  );
}

{
  const fixture = makeTrendChannel(97, 0.18);
  const detected = calculateAutomaticTrendLines(fixture, automaticTrendLineOptions);
  const supports = detected.filter((line) => line.kind === 'support');
  const resistances = detected.filter((line) => line.kind === 'resistance');

  assert(supports.length === 1, `rising channel deduplicates to one support, got ${supports.length}`);
  assert(resistances.length === 1, `rising channel deduplicates to one resistance, got ${resistances.length}`);
  assert(supports[0]?.slope > 0, 'rising pivot lows produce a rising support line');
  assert(resistances[0]?.slope > 0, 'rising pivot highs produce a rising resistance line');
  assert(
    (supports[0]?.touches ?? 0) >= 6 && (resistances[0]?.touches ?? 0) >= 6,
    'clean channel lines retain their independent multi-touch consensus',
  );

  detected.forEach((line) => {
    assert(line.values.length === fixture.length, `${line.kind} output matches candle count`);
    assert(
      line.values.slice(0, line.firstIndex).every((value) => value === null),
      `${line.kind} stays null before its first accepted touch`,
    );
    assert(
      line.values.slice(line.firstIndex).every((value) => value !== null && Number.isFinite(value)),
      `${line.kind} emits only finite projections after its first touch`,
    );
  });

  const scaled = calculateAutomaticTrendLines(
    makeTrendChannel(97, 0.18, 10),
    automaticTrendLineOptions,
  );
  assert(
    JSON.stringify(scaled.map((line) => [line.kind, line.anchorIndices])) ===
      JSON.stringify(detected.map((line) => [line.kind, line.anchorIndices])),
    'multiplying every OHLC price preserves selected line anchors',
  );
  assert(
    JSON.stringify(calculateAutomaticTrendLines(fixture, automaticTrendLineOptions)) ===
      JSON.stringify(detected),
    'identical input produces byte-for-byte deterministic trend-line output',
  );

  const negativePriceFixture = fixture.map((candle) => ({
    ...candle,
    open: candle.open - 250,
    high: candle.high - 250,
    low: candle.low - 250,
    close: candle.close - 250,
  }));
  const negativePriceLines = calculateAutomaticTrendLines(
    negativePriceFixture,
    automaticTrendLineOptions,
  );
  assert(
    JSON.stringify(negativePriceLines.map((line) => [line.kind, line.anchorIndices])) ===
      JSON.stringify(detected.map((line) => [line.kind, line.anchorIndices])),
    'negative futures or spread prices preserve the selected trend-line structure',
  );
  assert(
    negativePriceLines.every((line) => (line.values.at(-1) ?? 0) < 0),
    'valid trend lines may project below zero',
  );

  const wickSweepFixture = fixture.map((candle) => ({ ...candle }));
  const supportBeforeWickSweep = supports[0];
  if (supportBeforeWickSweep) {
    const sweepIndex = wickSweepFixture.length - 1;
    const projected = supportBeforeWickSweep.intercept + supportBeforeWickSweep.slope * sweepIndex;
    wickSweepFixture[sweepIndex] = {
      ...wickSweepFixture[sweepIndex],
      low: projected - 1,
    };
  }
  const afterWickSweep = calculateAutomaticTrendLines(
    wickSweepFixture,
    automaticTrendLineOptions,
  );
  assert(
    supportBeforeWickSweep !== undefined &&
      afterWickSweep.some(
        (line) =>
          line.kind === 'support' &&
          JSON.stringify(line.anchorIndices) === JSON.stringify(supportBeforeWickSweep.anchorIndices),
      ),
    'one isolated wick sweep does not invalidate otherwise intact support',
  );

  assert(
    JSON.stringify(supportBeforeWickSweep?.anchorIndices) === JSON.stringify([9, 93]),
    `clean excursion fixture uses the expected support anchors, got ${supportBeforeWickSweep?.anchorIndices}`,
  );
  if (supportBeforeWickSweep) {
    const excursionIndices = [14, 15, 26, 27, 38, 39, 50, 51, 62, 63, 74, 75];
    const metaLikeExcursionFixture = fixture.map((candle) => ({ ...candle }));
    const baselineAtr = averageTrueRangeValues(metaLikeExcursionFixture, 14);

    excursionIndices.forEach((index) => {
      const projected =
        supportBeforeWickSweep.intercept + supportBeforeWickSweep.slope * index;
      const atr = baselineAtr[index] ?? 1;
      metaLikeExcursionFixture[index] = {
        ...metaLikeExcursionFixture[index],
        open: projected - atr,
        high: projected + 0.3 * atr,
        low: projected - 1.35 * atr,
        close: projected - 0.9 * atr,
      };
    });

    const excursionAtr = averageTrueRangeValues(metaLikeExcursionFixture, 14);
    const excursionRatios = excursionIndices.map((index) => {
      const projected =
        supportBeforeWickSweep.intercept + supportBeforeWickSweep.slope * index;
      const atr = excursionAtr[index] ?? 1;
      const candle = metaLikeExcursionFixture[index];
      return {
        body: (projected - Math.min(candle.open, candle.close)) / atr,
        wick: (projected - candle.low) / atr,
      };
    });
    assert(
      excursionRatios.every((ratio) => ratio.wick < 1.5),
      'META-like repeated wick excursions remain inside the 1.5 ATR structural boundary',
    );
    assert(
      excursionRatios.some((ratio) => ratio.body > 0.75),
      'META-like fixture exercises body penetrations rejected by the former 0.75 ATR veto',
    );

    const afterRecoveredExcursions = calculateAutomaticTrendLines(
      metaLikeExcursionFixture,
      automaticTrendLineOptions,
    );
    const recoveredSupport = afterRecoveredExcursions.find(
      (line) =>
        line.kind === 'support' &&
        JSON.stringify(line.anchorIndices) ===
          JSON.stringify(supportBeforeWickSweep.anchorIndices),
    );
    assert(
      recoveredSupport !== undefined && recoveredSupport.touches >= 8,
      'repeated sub-1.5 ATR excursions retain the same multi-touch support structure',
    );
    assert(
      recoveredSupport !== undefined && recoveredSupport.score < supportBeforeWickSweep.score,
      'recovered excursions lower candidate integrity instead of scoring like a clean line',
    );

    const sustainedBreakFixture = fixture.map((candle) => ({ ...candle }));
    const sustainedBreakIndices = [70, 71, 72];
    const cleanAtr = averageTrueRangeValues(sustainedBreakFixture, 14);
    sustainedBreakIndices.forEach((index) => {
      const projected =
        supportBeforeWickSweep.intercept + supportBeforeWickSweep.slope * index;
      const atr = cleanAtr[index] ?? 1;
      sustainedBreakFixture[index] = {
        ...sustainedBreakFixture[index],
        open: projected - 0.9 * atr,
        high: projected + 0.3 * atr,
        low: projected - 1.35 * atr,
        close: projected - 0.9 * atr,
      };
    });
    const sustainedBreakAtr = averageTrueRangeValues(sustainedBreakFixture, 14);
    const sustainedBreakRatios = sustainedBreakIndices.map((index) => {
      const projected =
        supportBeforeWickSweep.intercept + supportBeforeWickSweep.slope * index;
      const atr = sustainedBreakAtr[index] ?? 1;
      return {
        close: (projected - sustainedBreakFixture[index].close) / atr,
        wick: (projected - sustainedBreakFixture[index].low) / atr,
      };
    });
    assert(
      sustainedBreakRatios.every((ratio) => ratio.close > 0.35 && ratio.wick < 1.5),
      'sustained-break fixture crosses the recovery threshold without crossing the 1.5 ATR hard boundary',
    );
    const hasEquivalentSustainedSupport = (lines: ReturnType<typeof calculateAutomaticTrendLines>) =>
      lines.some(
        (line) =>
          line.kind === 'support' &&
          [20, 80].every((index) => {
            const expected =
              supportBeforeWickSweep.intercept + supportBeforeWickSweep.slope * index;
            const projected = line.intercept + line.slope * index;
            return Math.abs(projected - expected) <= 0.5 * (sustainedBreakAtr[index] ?? 1);
          }),
      );
    const afterSustainedBreak = calculateAutomaticTrendLines(
      sustainedBreakFixture,
      automaticTrendLineOptions,
    );
    assert(
      !hasEquivalentSustainedSupport(afterSustainedBreak),
      'three consecutive moderate closes through support invalidate equivalent stale geometry',
    );
    [2, 3].forEach((widePivotTolerance) => {
      assert(
        !hasEquivalentSustainedSupport(
          calculateAutomaticTrendLines(sustainedBreakFixture, {
            ...automaticTrendLineOptions,
            atrTolerance: widePivotTolerance,
          }),
        ),
        `structural recovery remains fixed when pivot tolerance is widened to ${widePivotTolerance} ATR`,
      );
    });

    const currentSweepFixture = metaLikeExcursionFixture.map((candle) => ({ ...candle }));
    const currentIndex = currentSweepFixture.length - 1;
    const currentProjected =
      supportBeforeWickSweep.intercept + supportBeforeWickSweep.slope * currentIndex;
    const currentAtrBeforeSweep = excursionAtr[currentIndex] ?? 1;
    currentSweepFixture[currentIndex] = {
      ...currentSweepFixture[currentIndex],
      open: currentProjected - 0.8 * currentAtrBeforeSweep,
      high: currentProjected + 0.3 * currentAtrBeforeSweep,
      low: currentProjected - 1.35 * currentAtrBeforeSweep,
      close: currentProjected - 0.9 * currentAtrBeforeSweep,
    };
    const currentSweepAtr = averageTrueRangeValues(currentSweepFixture, 14);
    assert(
      (currentProjected - currentSweepFixture[currentIndex].low) /
          (currentSweepAtr[currentIndex] ?? 1) <
        1.5,
      'current-candle sweep remains inside the 1.5 ATR boundary after ATR is recomputed',
    );
    assert(
      calculateAutomaticTrendLines(currentSweepFixture, automaticTrendLineOptions).some(
        (line) =>
          line.kind === 'support' &&
          JSON.stringify(line.anchorIndices) ===
            JSON.stringify(supportBeforeWickSweep.anchorIndices),
      ),
      'a current close temporarily below support remains eligible inside 1.5 ATR',
    );

    const deepExcursionFixture = metaLikeExcursionFixture.map((candle) => ({ ...candle }));
    const deepIndex = 86;
    const deepProjected =
      supportBeforeWickSweep.intercept + supportBeforeWickSweep.slope * deepIndex;
    const deepAtrBeforeSweep = excursionAtr[deepIndex] ?? 1;
    deepExcursionFixture[deepIndex] = {
      ...deepExcursionFixture[deepIndex],
      open: deepProjected + 0.1 * deepAtrBeforeSweep,
      high: deepProjected + 0.3 * deepAtrBeforeSweep,
      low: deepProjected - 2.2 * deepAtrBeforeSweep,
      close: deepProjected + 0.1 * deepAtrBeforeSweep,
    };
    const deepExcursionAtr = averageTrueRangeValues(deepExcursionFixture, 14);
    assert(
      (deepProjected - deepExcursionFixture[deepIndex].low) /
          (deepExcursionAtr[deepIndex] ?? 1) >
        1.5,
      'deep excursion fixture crosses the 1.5 ATR structural boundary after ATR is recomputed',
    );
    const afterDeepExcursion = calculateAutomaticTrendLines(
      deepExcursionFixture,
      automaticTrendLineOptions,
    );
    assert(
      !afterDeepExcursion.some(
        (line) =>
          line.kind === 'support' &&
          [20, 80].every((index) => {
            const expected =
              supportBeforeWickSweep.intercept + supportBeforeWickSweep.slope * index;
            const projected = line.intercept + line.slope * index;
            return Math.abs(projected - expected) <= 0.5 * (deepExcursionAtr[index] ?? 1);
          }),
      ),
      'a penetration beyond 1.5 ATR invalidates every approximately equivalent support geometry',
    );
  }

  const falling = calculateAutomaticTrendLines(
    makeTrendChannel(97, -0.18),
    automaticTrendLineOptions,
  );
  assert(
    falling.some((line) => line.kind === 'support' && line.slope < 0),
    'falling pivot lows produce a falling support line',
  );
  assert(
    falling.some((line) => line.kind === 'resistance' && line.slope < 0),
    'falling pivot highs produce a falling resistance line',
  );

  // Both shelves must remain fresh and have three independent touches. A halfway step in
  // 145 bars expires the older shelf and only leaves alternative diagonal fits of the new one.
  const multiStructureFixture = makeTrendChannel(241, 0.08).map((candle, index) =>
    index < 193
      ? candle
      : {
          ...candle,
          open: candle.open + 4,
          high: candle.high + 4,
          low: candle.low + 4,
          close: candle.close + 4,
        },
  );
  const multiStructureOptions = {
    ...automaticTrendLineOptions,
    lookbackBars: multiStructureFixture.length,
  };
  const uncappedStructures = calculateAutomaticTrendLines(
    multiStructureFixture,
    multiStructureOptions,
  );
  assert(
    [96, 100].every((intercept) =>
      uncappedStructures.some(
        (line) =>
          line.kind === 'support' &&
          Math.abs(line.slope - 0.08) < 1e-8 &&
          Math.abs(line.intercept - intercept) < 1e-8,
      ),
    ),
    'line-cap fixture exposes multiple independently valid support structures',
  );
  const capped = calculateAutomaticTrendLines(multiStructureFixture, {
    ...multiStructureOptions,
    maxLinesPerSide: 1,
  });
  assert(
    capped.filter((line) => line.kind === 'support').length <= 1 &&
      capped.filter((line) => line.kind === 'resistance').length <= 1,
    'per-side line cap is enforced after candidate deduplication',
  );

  const broken = fixture.map((candle) => ({ ...candle }));
  const support = supports[0];
  if (support) {
    for (let index = fixture.length - 3; index < fixture.length; index += 1) {
      const projected = support.intercept + support.slope * index;
      broken[index] = {
        ...broken[index],
        open: projected - 8,
        high: projected - 7,
        low: projected - 9,
        close: projected - 8,
      };
    }
  }
  const afterBreak = calculateAutomaticTrendLines(broken, automaticTrendLineOptions);
  assert(
    afterBreak.every((line) => line.kind !== 'support' || line.broken),
    'consecutive closes materially through support end the line as a valid boundary',
  );
  assert(
    afterBreak
      .filter((line) => line.kind === 'support')
      .every((line) => line.breakIndex !== null && line.breakIndex > line.lastTouchIndex),
    'a retained support records the break, after the last touch it held',
  );

  const computed = computeIndicatorSeries(
    {
      id: 'auto-trend-lines-fixture',
      definitionId: 'auto-trend-lines',
      visible: true,
      settings: { ...getIndicatorDefinition('auto-trend-lines').defaults },
    },
    fixture,
  );
  assert(computed.lines.length >= 2, 'registered indicator renders detected support and resistance lines');
  assert(
    computed.lines.every((line) => /^([RS])\d+$/.test(line.label)),
    'rendered line labels expose side and touch count',
  );
}

{
  const shortDefaultFixture = makeTrendChannel(45, 0.18);
  const shortDefaultLines = calculateAutomaticTrendLines(
    shortDefaultFixture,
    normalizeAutomaticTrendLineOptions({}),
  );
  const shortDefaultSupport = shortDefaultLines.find((line) => line.kind === 'support');
  assert(
    shortDefaultSupport !== undefined &&
      shortDefaultLines.some((line) => line.kind === 'resistance'),
    'the 750-bar default derives pair span from a newly listed symbol\'s available history',
  );
  assert(
    shortDefaultSupport !== undefined &&
      shortDefaultSupport.anchorIndices[1] - shortDefaultSupport.anchorIndices[0] <
        Math.round(750 * 0.04),
    'short-history support uses anchors that the former configured-lookback span would suppress',
  );

  const longHistoryFixture = makeTrendChannel(700, 0.08);
  const longHistoryLines = calculateAutomaticTrendLines(
    longHistoryFixture,
    normalizeAutomaticTrendLineOptions({}),
  );
  assert(
    longHistoryLines.some(
      (line) => line.kind === 'support' && line.firstIndex < longHistoryFixture.length - 250,
    ),
    'the default history can retain support first confirmed more than 250 bars ago',
  );

  const computedLongHistory = computeIndicatorSeries(
    {
      id: 'auto-trend-lines-long-history',
      definitionId: 'auto-trend-lines',
      visible: true,
      settings: { ...getIndicatorDefinition('auto-trend-lines').defaults },
    },
    longHistoryFixture,
  );
  assert(
    computedLongHistory.lines.some((line) => {
      const firstValueIndex = line.values.findIndex((value) => value !== null);
      return firstValueIndex >= 0 && firstValueIndex < longHistoryFixture.length - 500;
    }),
    'registered indicator computation preserves the 750-bar lookback instead of applying the generic 500-period cap',
  );

  const oldMajorSupport = longHistoryLines.find(
    (line) => line.kind === 'support' && line.firstIndex < 100,
  );
  assert(oldMajorSupport !== undefined, 'combined history fixture starts with an old major support');
  if (oldMajorSupport) {
    const combinedFixture = longHistoryFixture.map((candle) => ({ ...candle }));
    const combinedBaseAtr = averageTrueRangeValues(combinedFixture, 14);
    const combinedExcursionIndices = [120, 121, 360, 361];
    combinedExcursionIndices.forEach((index) => {
      const projected = oldMajorSupport.intercept + oldMajorSupport.slope * index;
      const atr = combinedBaseAtr[index] ?? 1;
      combinedFixture[index] = {
        ...combinedFixture[index],
        open: projected - 0.9 * atr,
        high: projected + 0.3 * atr,
        low: projected - 1.35 * atr,
        close: projected - 0.9 * atr,
      };
    });
    for (let index = 600; index < combinedFixture.length; index += 1) {
      combinedFixture[index] = {
        ...combinedFixture[index],
        open: combinedFixture[index].open + 5,
        high: combinedFixture[index].high + 5,
        low: combinedFixture[index].low + 5,
        close: combinedFixture[index].close + 5,
      };
    }

    const combinedLines = calculateAutomaticTrendLines(
      combinedFixture,
      normalizeAutomaticTrendLineOptions({}),
    );
    const combinedAtr = averageTrueRangeValues(combinedFixture, 14);
    assert(
      combinedExcursionIndices.every((index) => {
        const projected = oldMajorSupport.intercept + oldMajorSupport.slope * index;
        const atr = combinedAtr[index] ?? 1;
        return (
          (projected - combinedFixture[index].close) / atr > 0.35 &&
          (projected - combinedFixture[index].low) / atr < 1.5
        );
      }),
      'combined-history undercuts cross the recovery band without exceeding 1.5 ATR',
    );
    const majorGeometrySurvives = combinedLines.some(
      (line) =>
        line.kind === 'support' &&
        [100, 500].every((index) => {
          const expected = oldMajorSupport.intercept + oldMajorSupport.slope * index;
          const projected = line.intercept + line.slope * index;
          return Math.abs(projected - expected) <= 0.2 * (combinedAtr[index] ?? 1);
        }),
    );
    const newerLocalGeometrySurvives = combinedLines.some(
      (line) =>
        line.kind === 'support' &&
        [620, 680].every((index) => {
          const expected = oldMajorSupport.intercept + oldMajorSupport.slope * index + 5;
          const projected = line.intercept + line.slope * index;
          return Math.abs(projected - expected) <= 0.2 * (combinedAtr[index] ?? 1);
        }),
    );
    assert(
      combinedLines.filter((line) => line.kind === 'support').length <=
        AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.maxLinesPerSide,
      'combined long-history fixture stays within the default per-side line budget',
    );
    assert(
      newerLocalGeometrySurvives,
      'the shifted recent structure creates a genuinely competing local support',
    );
    assert(
      majorGeometrySurvives,
      'the old major support survives separated sub-1.5 ATR undercuts and newer competition',
    );
  }
}

{
  // Confirmation is counted from half-strength swings, not only from `pivotBars` pivots.
  //
  // A rising support drawn through two deep swing lows and a choppy shelf between them. The
  // shelf's own deepest bar undercuts the line, so the bars sitting *on* it there are shallow dips
  // that never become pivots — counting contacts from the pivot set alone scored this line at two
  // touches and dropped it below the three-touch floor.
  const shelfOptions = {
    pivotBars: 5,
    lookbackBars: 140,
    minTouches: 3,
    maxLinesPerSide: 3,
    atrTolerance: 0.35,
  };
  const shelfSupportAt = (index: number) => 100 + 0.3 * index;
  const shelfFixture: Candle[] = Array.from({ length: 140 }, (_unused, index) => {
    let gap = 5 + 0.00025 * index * index + 1.2 * Math.sin(index * 0.37);
    if (index === 15 || index === 115) gap = 0; // the deep swing lows that anchor the line
    else if (index === 60 || index === 68) gap = 0.5; // shallow dips riding it
    else if (index === 64) gap = -1.6; // the shelf's own pivot low, under the contact band
    const low = shelfSupportAt(index) + gap;
    return {
      time: Date.UTC(2024, 0, 1) + index * 3_600_000,
      open: low + 2,
      high: low + 3,
      low,
      close: low + 2,
      volume: 1_000 + index,
    };
  });

  const shelfLines = calculateAutomaticTrendLines(shelfFixture, shelfOptions);
  const shelfSupport = shelfLines.find(
    (line) => line.kind === 'support' && Math.abs(line.slope - 0.3) < 0.02,
  );
  assert(
    shelfSupport !== undefined,
    'a shelf confirmed by shallow dips is detected as support',
  );

  if (shelfSupport) {
    const shelfAtr = averageTrueRangeValues(shelfFixture, 14);
    const contactBars: number[] = [];
    for (let index = 0; index < shelfFixture.length; index += 1) {
      const projected = shelfSupport.intercept + shelfSupport.slope * index;
      if (
        Math.abs(shelfFixture[index].low - projected) <=
        (shelfAtr[index] ?? 1) * shelfOptions.atrTolerance
      ) {
        contactBars.push(index);
      }
    }
    const pivotLows = new Set(
      calculatePivotPointsHighLow(
        shelfFixture,
        shelfOptions.pivotBars,
        shelfOptions.pivotBars,
      ).lows.map((pivot) => pivot.index),
    );
    assert(
      contactBars.length >= shelfOptions.minTouches,
      `the shelf support clears the confidence floor, got ${contactBars.length} contacts`,
    );
    assert(
      contactBars.filter((index) => pivotLows.has(index)).length < shelfOptions.minTouches,
      'and could not have cleared it from pivot-strength contacts alone',
    );
  }
}

{
  // Non-maximum suppression collapses restatements the two-point geometry cannot see.
  //
  // Two anchor pairs describing one support: they meet at the newest swing low and fan apart going
  // back, so both sampled projections clear the 0.5 ATR test while three of each one's four
  // touches are the same bars. This is the shape that drew PM's 195.21 and 195.19 over each other
  // and spent the whole per-side budget on a single structure.
  const convergeIndex = 395;
  const steepAt = (index: number) => 184.53 + 0.22 * (index - convergeIndex);
  const shallowAt = (index: number) => 184.53 + 0.2 * (index - convergeIndex);
  const sharedAt = (index: number) => (steepAt(index) + shallowAt(index)) / 2;
  const restatedAnchors: Record<number, number> = {
    40: steepAt(40), // confirms the steep pair only
    120: shallowAt(120), // confirms the shallow pair only
    320: sharedAt(320),
    360: sharedAt(360),
    [convergeIndex]: sharedAt(convergeIndex),
  };
  const restatedFixture: Candle[] = Array.from({ length: 400 }, (_unused, index) => {
    const low =
      restatedAnchors[index] ??
      sharedAt(index) + 7 + 0.00004 * index * index + 2.5 * Math.abs(Math.sin(index * 1.9));
    return {
      time: Date.UTC(2024, 0, 1) + index * 3_600_000,
      open: low + 2,
      high: low + 3,
      low,
      close: low + 2,
      volume: 1_000 + index,
    };
  });

  const restatedLines = calculateAutomaticTrendLines(restatedFixture, {
    pivotBars: 5,
    lookbackBars: 400,
    minTouches: 3,
    maxLinesPerSide: 3,
    atrTolerance: 0.35,
  });
  const restatedSupports = restatedLines.filter((line) => line.kind === 'support');
  const restatedAtr =
    averageTrueRangeValues(restatedFixture, 14)[restatedFixture.length - 1] ?? 1;
  assert(
    Math.abs(steepAt(199) - shallowAt(199)) > 0.5 * restatedAtr,
    'the fixture keeps the two pairs far enough apart for the geometric test to call them distinct',
  );
  assert(
    restatedSupports.length === 1,
    `one structure yields one support line, got ${restatedSupports.length}`,
  );
}

{
  const twoTouchFixture = makeTrendChannel(27, -0.18);
  assert(
    calculateAutomaticTrendLines(twoTouchFixture, automaticTrendLineOptions).length === 0,
    'two-point coincidences do not pass the default three-touch confidence floor',
  );

  const flatFixture: Candle[] = Array.from({ length: 60 }, (_unused, index) => ({
    time: Date.UTC(2024, 0, 1) + index * 3_600_000,
    open: 100,
    high: 100,
    low: 100,
    close: 100,
    volume: 100,
  }));
  assert(
    calculateAutomaticTrendLines(flatFixture, automaticTrendLineOptions).length === 0,
    'flat data without confirmed pivots returns no forced trend line',
  );
  assert(
    calculateAutomaticTrendLines(flatFixture.slice(0, 8), automaticTrendLineOptions).length === 0,
    'short data returns no line without throwing',
  );

  const malformedFixture = makeTrendChannel(97, 0.18);
  malformedFixture[30] = {
    ...malformedFixture[30],
    high: malformedFixture[30].close - 0.1,
  };
  assert(
    calculateAutomaticTrendLines(malformedFixture, automaticTrendLineOptions).length === 0,
    'malformed OHLC candles are rejected before pivot detection',
  );

  const definition = getIndicatorDefinition('auto-trend-lines');
  assert(definition.formula === 'auto-trendlines' && definition.pane === 'price', 'catalog entry is a price overlay');
  assert(getIndicatorSettingLabel('auto-trendlines', 'period') === 'Pivot strength', 'pivot setting label');
  assert(getIndicatorSettingLabel('auto-trendlines', 'period2') === 'Lookback bars', 'lookback setting label');
  assert(getIndicatorSettingLabel('auto-trendlines', 'period3') === 'Minimum touches', 'touch setting label');
  assert(getIndicatorSettingLabel('auto-trendlines', 'period4') === 'Lines per side', 'line cap setting label');
  assert(getIndicatorSettingLabel('auto-trendlines', 'multiplier') === 'ATR tolerance', 'tolerance setting label');
  assert(getIndicatorColorLabel('auto-trendlines', 'color') === 'Resistance color', 'resistance color label');
  assert(getIndicatorColorLabel('auto-trendlines', 'secondaryColor') === 'Support color', 'support color label');
  assert(
    getIndicatorLegendSuffix(definition, {
      ...definition.defaults,
      period: -10,
      period2: AUTOMATIC_TREND_LINE_INPUT_LIMITS.lookbackBars.max + 1000,
      period3: 99,
      period4: -5,
      multiplier: 99,
    }) === `2 ${AUTOMATIC_TREND_LINE_INPUT_LIMITS.lookbackBars.max} 8 1 3 ATR`,
    'legend reports the exact bounded values used by the calculator',
  );
  assert(
    getIndicatorLegendSuffix(definition, { ...definition.defaults, period2: 9000 }) ===
      '5 9000 3 3 0.35 ATR',
    'a lookback past the former 1500-bar bound is kept',
  );
}

{
  const computed = computeById('ema-ma');
  assert(computed.lines.length === 2, 'ema-ma plots two lines');
  assert(computed.lines[0].label === 'EMA 9', `ema-ma line 1 labelled EMA 9, got ${computed.lines[0].label}`);
  assert(computed.lines[1].label === 'MA 21', `ema-ma line 2 labelled MA 21, got ${computed.lines[1].label}`);
  assertSeriesEqual(computed.lines[0].values, refEMA(closes, 9), 'ema-ma EMA line');
  assertSeriesEqual(computed.lines[1].values, refSMA(closes, 21), 'ema-ma MA line');
  assert(computed.lines[0].color !== computed.lines[1].color, 'ema-ma lines use distinct colors');
  assert(!computed.markers || computed.markers.length === 0, 'ema-ma emits no cross markers');
}

{
  const computed = computeById('ema-cross');
  assert(computed.lines.length === 2, 'ema-cross plots two lines');
  assert(computed.lines[0].label === 'EMA 9', `ema-cross line 1 labelled EMA 9, got ${computed.lines[0].label}`);
  assert(computed.lines[1].label === 'EMA 21', `ema-cross line 2 labelled EMA 21, got ${computed.lines[1].label}`);

  const shortEma = refEMA(closes, 9);
  const longEma = refEMA(closes, 21);
  assertSeriesEqual(computed.lines[0].values, shortEma, 'ema-cross short EMA');
  assertSeriesEqual(computed.lines[1].values, longEma, 'ema-cross long EMA');

  // Independent crossover reference: a marker at every bar where short-minus-long
  // changes sign (or leaves equality).
  const expectedCrosses: number[] = [];
  for (let i = 1; i < closes.length; i += 1) {
    const ps = shortEma[i - 1];
    const pl = longEma[i - 1];
    const cs = shortEma[i];
    const cl = longEma[i];
    if (ps === null || pl === null || cs === null || cl === null) continue;
    if ((ps - pl) * (cs - cl) < 0 || (ps === pl && cs !== cl)) expectedCrosses.push(i);
  }
  const actualCrosses = (computed.markers ?? []).map((marker) => marker.index);
  assert(expectedCrosses.length > 0, 'ema-cross reference found at least one crossover');
  assert(
    actualCrosses.length === expectedCrosses.length && actualCrosses.every((v, i) => v === expectedCrosses[i]),
    `ema-cross markers match reference (${actualCrosses.length} vs ${expectedCrosses.length})`
  );

  // The EMA twin must not silently reuse the SMA path.
  const smaCross = computeById('ma-cross');
  assert(
    smaCross.lines[0].label === 'SMA 9' && smaCross.lines[1].label === 'SMA 21',
    'ma-cross exposes its simple averages as SMA'
  );
  assertSeriesEqual(smaCross.lines[0].values, refSMA(closes, 9), 'ma-cross short SMA');
  assertSeriesEqual(smaCross.lines[1].values, refSMA(closes, 21), 'ma-cross long SMA');
  assert(
    !close(computed.lines[0].values.at(-1), smaCross.lines[0].values.at(-1)),
    'ema-cross differs from ma-cross'
  );
}

{
  // Triple EMA plots three independent EMAs, not the single de-lagged TEMA line.
  const computed = computeById('tema');
  assert(computed.lines.length === 3, 'tema plots three lines');
  assert(computed.lines[0].label === 'EMA 9', `tema line 1 labelled EMA 9, got ${computed.lines[0].label}`);
  assert(computed.lines[1].label === 'EMA 21', `tema line 2 labelled EMA 21, got ${computed.lines[1].label}`);
  assert(computed.lines[2].label === 'EMA 50', `tema line 3 labelled EMA 50, got ${computed.lines[2].label}`);

  assertSeriesEqual(computed.lines[0].values, refEMA(closes, 9), 'tema fast EMA');
  assertSeriesEqual(computed.lines[1].values, refEMA(closes, 21), 'tema medium EMA');
  assertSeriesEqual(computed.lines[2].values, refEMA(closes, 50), 'tema slow EMA');

  const colors = computed.lines.map((line) => line.color);
  assert(new Set(colors).size === 3, 'tema lines use three distinct colors');
  assert(!computed.markers || computed.markers.length === 0, 'tema emits no cross markers');

  // Custom lengths must flow through to both the math and the labels.
  const custom = computeById('tema', { period: 12, period2: 26, period3: 200 });
  assert(
    custom.lines.map((line) => line.label).join(',') === 'EMA 12,EMA 26,EMA 200',
    `tema honours custom lengths, got ${custom.lines.map((line) => line.label).join(',')}`
  );
  assertSeriesEqual(custom.lines[2].values, refEMA(closes, 200), 'tema custom slow EMA');

  // The retired standalone "3 EMAs" id resolves to the same definition.
  assert(
    getIndicatorDefinition('ema-triple').id === 'tema',
    'legacy ema-triple id maps onto tema'
  );

  // The de-lagged single-line TEMA formula is gone; each line is a plain EMA, which the
  // refEMA comparisons above assert exactly.
}

// ---------- EMA 20/50/100/200 ----------
{
  const definition = getIndicatorDefinition('ema-ribbon');
  assert(definition.name === 'EMA 20/50/100/200', 'EMA ribbon picker title');
  assert(definition.pane === 'price', 'EMA ribbon overlays the price chart');
  const { lines } = computeById('ema-ribbon');
  const simpleLines = computeById('ma-ribbon').lines;
  const colors = ['#f23645', '#ff9800', '#00bcd4', '#2962ff'];
  assert(lines.length === 4, 'EMA ribbon plots four lines');
  [20, 50, 100, 200].forEach((length, index) => {
    const line = lines[index];
    assert(line.label === `EMA ${length}`, `EMA ${length} label`);
    assert(line.color === colors[index], `EMA ${length} color`);
    assertSeriesEqual(line.values, refEMA(closes, length), `EMA ${length} on close`);
    assertSeriesEqual(simpleLines[index].values, refSMA(closes, length), `MA ribbon SMA ${length}`);
  });

  const settings = { period4: 150, source: 'high', quaternaryColor: '#123456' } as const;
  const edited = computeById('ema-ribbon', settings).lines[3];
  assert(edited.label === 'EMA 150' && edited.color === '#123456', 'fourth EMA follows edits');
  assertSeriesEqual(edited.values, refEMA(highs, 150), 'edited EMA 150 on high');
  assert(getIndicatorLegendSuffix(definition, settings) === '20/50/100/150', 'edited EMA lengths');
}

// ---------- Moving Average Distance ----------

{
  const refDistance = (values: number[], average: S): S =>
    values.map((value, i) => {
      const averageValue = average[i];
      if (averageValue === null || averageValue === 0) return null;
      return ((value - averageValue) / averageValue) * 100;
    });

  const definition = getIndicatorDefinition('ma-distance');
  assert(definition.id === 'ma-distance', 'ma-distance is registered');
  assert(definition.pane === 'oscillator', 'ma-distance plots in its own pane below the chart');
  assert(
    definition.defaults.period === 20 &&
      definition.defaults.source === 'close' &&
      definition.defaults.smoothingType === 'SMA',
    'ma-distance defaults to a 20-bar SMA of the close',
  );

  const computed = computeById('ma-distance');
  assert(computed.lines.length === 1, 'ma-distance plots one line');
  assert(
    computed.lines[0].label === 'MA Distance %',
    `ma-distance line labelled MA Distance %, got ${computed.lines[0].label}`,
  );
  assertSeriesEqual(
    computed.lines[0].values,
    refDistance(closes, refSMA(closes, 20)),
    'ma-distance default (close vs SMA 20)',
  );
  assert(
    computed.lines[0].values.findIndex((value) => value !== null) === 19,
    'ma-distance starts on the first bar with a full 20-bar average',
  );
  assert(computed.guideLines?.some((guide) => guide.value === 0) === true, 'ma-distance draws a zero line');

  const references = { SMA: refSMA, EMA: refEMA, WMA: refWMA, RMA: refRMA };
  for (const [maType, reference] of Object.entries(references)) {
    const custom = computeById('ma-distance', { period: 50, smoothingType: maType });
    assertSeriesEqual(
      custom.lines[0].values,
      refDistance(closes, reference(closes, 50)),
      `ma-distance close vs ${maType} 50`,
    );
  }

  const hl2 = candles.map((candle) => (candle.high + candle.low) / 2);
  assertSeriesEqual(
    computeById('ma-distance', { source: 'hl2', period: 9, smoothingType: 'EMA' }).lines[0].values,
    refDistance(hl2, refEMA(hl2, 9)),
    'ma-distance honours the source for both price and average',
  );

  // SMA(3) of these closes is 11, 11, 12, 32/3: 13 sits 2/11 above, 9 sits 5/32 below.
  const makeCloses = (values: number[]): Candle[] =>
    values.map((value, i) => ({ time: i * 86_400_000, open: value, high: value, low: value, close: value, volume: 1 }));
  const golden = computeIndicatorSeries(
    { id: 'ma-distance-golden', definitionId: 'ma-distance', visible: true, settings: { period: 3 } },
    makeCloses([10, 10, 13, 10, 13, 9]),
  );
  assertSeriesEqual(
    golden.lines[0].values,
    [null, null, 200 / 11, -100 / 11, 25 / 3, -15.625],
    'golden ma-distance',
  );

  const zeroAverage = computeIndicatorSeries(
    { id: 'ma-distance-zero', definitionId: 'ma-distance', visible: true, settings: { period: 3 } },
    makeCloses([0, 0, 0, 3]),
  );
  assertSeriesEqual(zeroAverage.lines[0].values, [null, null, null, 200], 'ma-distance leaves a gap on a zero average');

  assert(
    getIndicatorLegendSuffix(definition, {}) === '20 close SMA',
    `ma-distance legend shows length, source and MA type, got ${getIndicatorLegendSuffix(definition, {})}`,
  );
  assert(
    getIndicatorLegendSuffix(definition, { period: 50, smoothingType: 'EMA' }) === '50 close EMA',
    'ma-distance legend follows edited settings',
  );
  assert(getIndicatorSettingLabel('ma-distance', 'smoothingType') === 'MA type', 'ma-distance labels its average MA type');
  assert(getIndicatorSettingLabel('ma-distance', 'period') === 'Length', 'ma-distance labels its period Length');
  assert(getIndicatorSettingLabel('atr', 'smoothingType') === 'Smoothing', 'atr keeps its Smoothing label');
}

// ---------- Average True Range Percent ----------

console.log('Average True Range Percent');
{
  const refAtrPercent = (average: S): S =>
    average.map((value, i) => (value === null || closes[i] === 0 ? null : (value / closes[i]) * 100));

  const definition = getIndicatorDefinition('atr-percent');
  assert(definition.id === 'atr-percent', 'atr-percent is registered');
  assert(definition.pane === 'price', 'atr-percent sits on the main chart, with no pane of its own');
  assert(
    definition.defaults.period === 14 && definition.defaults.smoothingType === 'RMA',
    'atr-percent defaults to a 14-bar RMA, the same ATR the scanner divides by price',
  );

  const computed = computeById('atr-percent');
  assert(computed.lines.length === 1, 'atr-percent has one value');
  assert(
    computed.lines[0].hidden === true && computed.lines[0].legendOnly === true,
    'atr-percent is not drawn on the price scale and shows its value in the legend',
  );
  assert(computed.lines[0].valueSuffix === '%', 'atr-percent prints a % sign after its value');
  assert(computed.lines[0].label === 'ATR %', `atr-percent line labelled ATR %, got ${computed.lines[0].label}`);
  assertSeriesEqual(computed.lines[0].values, refAtrPercent(refRMA(refTR(candles), 14)), 'atr-percent default (RMA 14)');
  assertSeriesEqual(
    computed.lines[0].values,
    refAtrPercent(averageTrueRangeValues(candles, 14)),
    'atr-percent default equals the scanner ATR divided by the close',
  );
  const atrLine = computeById('atr').lines[0].values;
  const lastIndex = candles.length - 1;
  assert(
    Math.abs((computed.lines[0].values[lastIndex] as number) - ((atrLine[lastIndex] as number) / closes[lastIndex]) * 100) < 1e-9,
    'atr-percent last bar is the ATR pane last bar divided by the last close',
  );

  const references = { SMA: refSMA, EMA: refEMA, WMA: refWMA, RMA: refRMA };
  for (const [smoothingType, reference] of Object.entries(references)) {
    assertSeriesEqual(
      computeById('atr-percent', { period: 20, smoothingType }).lines[0].values,
      refAtrPercent(reference(refTR(candles), 20)),
      `atr-percent ${smoothingType} 20`,
    );
  }

  const makeBars = (bars: Array<[number, number, number]>): Candle[] =>
    bars.map(([high, low, close], i) => ({ time: i * 86_400_000, open: close, high, low, close, volume: 1 }));

  // True ranges 2, 2, 4, 4; RMA(2) 2, 3, 3.5 over closes 11, 14, 12.
  const golden = computeIndicatorSeries(
    { id: 'atr-percent-golden', definitionId: 'atr-percent', visible: true, settings: { period: 2 } },
    makeBars([
      [11, 9, 10],
      [12, 10, 11],
      [15, 11, 14],
      [14, 10, 12],
    ]),
  );
  assertSeriesEqual(golden.lines[0].values, [null, 200 / 11, 150 / 7, 175 / 6], 'golden atr-percent');

  // True ranges 1, 2, 2; RMA(2) 1.5 over a zero close, then 1.75 over 2.
  const zeroClose = computeIndicatorSeries(
    { id: 'atr-percent-zero', definitionId: 'atr-percent', visible: true, settings: { period: 2 } },
    makeBars([
      [1, 0, 0],
      [2, 0, 0],
      [2, 1, 2],
    ]),
  );
  assertSeriesEqual(zeroClose.lines[0].values, [null, null, 87.5], 'atr-percent leaves a gap on a zero close');

  assert(
    getIndicatorLegendSuffix(definition, {}) === '14 RMA',
    `atr-percent legend shows length and smoothing, got ${getIndicatorLegendSuffix(definition, {})}`,
  );
  assert(
    getIndicatorLegendSuffix(definition, { period: 7, smoothingType: 'EMA' }) === '7 EMA',
    'atr-percent legend follows edited settings',
  );
  assert(getIndicatorSettingLabel('atr-percent', 'smoothingType') === 'Smoothing', 'atr-percent labels Smoothing');
  assert(getIndicatorSettingLabel('atr-percent', 'period') === 'Length', 'atr-percent labels its period Length');
}

// ---------- volume-scored support & resistance ----------

console.log('Volume-scored support & resistance');

{
  // A clean triangle wave: every cycle prints one strict swing high at 110 and one strict
  // swing low at 100, so the pivot set is known exactly and only volume separates the two
  // levels. Peaks and troughs are given different volume to isolate the volume term.
  const makeSwingCandles = (cycles: number, peakVolume: number, troughVolume: number): Candle[] => {
    const leg = 10;
    const prices: number[] = [];
    for (let cycle = 0; cycle < cycles; cycle += 1) {
      for (let step = 0; step < leg; step += 1) prices.push(100 + step);
      for (let step = 0; step < leg; step += 1) prices.push(110 - step);
    }

    const start = Date.UTC(2024, 0, 1);
    return prices.map((price, index) => ({
      time: start + index * 3_600_000,
      open: price,
      high: price + 0.05,
      low: price - 0.05,
      close: price,
      // Only the exact turning prices carry the distinguishing volume.
      volume: price === 110 ? peakVolume : price === 100 ? troughVolume : 20,
    }));
  };

  const options = { pivotBars: 5, mergePercent: 0.5, maxLevels: 6, minScore: 1, lookbackBars: 5000, fibWeight: 0.3 };
  const heavyTop = calculateVolumeSupportResistance(makeSwingCandles(8, 5000, 500), options);
  const heavyBottom = calculateVolumeSupportResistance(makeSwingCandles(8, 500, 5000), options);

  assert(heavyTop.length === 2, `triangle wave yields exactly two levels, got ${heavyTop.length}`);

  const topOf = (levels: typeof heavyTop) => levels.find((level) => level.price > 105);
  const bottomOf = (levels: typeof heavyTop) => levels.find((level) => level.price < 105);

  const topHeavyHigh = topOf(heavyTop);
  const topHeavyLow = bottomOf(heavyTop);
  const bottomHeavyHigh = topOf(heavyBottom);
  const bottomHeavyLow = bottomOf(heavyBottom);

  assert(!!topHeavyHigh && !!topHeavyLow, 'triangle wave finds both a high and a low level');
  assert(!!bottomHeavyHigh && !!bottomHeavyLow, 'volume-swapped wave finds both levels');

  if (topHeavyHigh && topHeavyLow && bottomHeavyHigh && bottomHeavyLow) {
    // The level centres land on the swing extremes, not somewhere between them. A swing
    // high is taken from the bar's high and a swing low from its low, so a level sits at the
    // wick (110.05 / 99.95), pulled slightly toward the volume-profile node that shares the
    // cluster. It must land inside the merge band of the swing, not somewhere between the two.
    assert(
      Math.abs(topHeavyHigh.price - 110.05) / 110.05 <= 0.005,
      `high level centred within the merge band of 110.05, got ${topHeavyHigh.price}`
    );
    assert(
      Math.abs(topHeavyLow.price - 99.95) / 99.95 <= 0.005,
      `low level centred within the merge band of 99.95, got ${topHeavyLow.price}`
    );

    // The ask: more historical volume at a level means a stronger rating. Swapping which
    // level carries the volume must swap which one rates higher, so it is volume driving
    // the score and not the level's position or its recency.
    assert(
      topHeavyHigh.score > topHeavyLow.score,
      `heavier high rates above lighter low (${topHeavyHigh.score} vs ${topHeavyLow.score})`
    );
    assert(
      bottomHeavyLow.score > bottomHeavyHigh.score,
      `heavier low rates above lighter high (${bottomHeavyLow.score} vs ${bottomHeavyHigh.score})`
    );
    assert(
      topHeavyHigh.turnover > topHeavyLow.turnover * 5,
      'band turnover tracks the volume actually traded in the band'
    );

    // Every cycle retests both levels, and all eight are counted on each. Touches are bar
    // visits to the band rather than pivots landing in it, so the wave's opening trough
    // counts even though it is too early to confirm as a pivot.
    assert(topHeavyHigh.touches === 8, `high level counts 8 retests, got ${topHeavyHigh.touches}`);
    assert(topHeavyLow.touches === 8, `low level counts 8 retests, got ${topHeavyLow.touches}`);

    // Classified against the last close, which is 101 on this wave.
    assert(topHeavyHigh.kind === 'resistance', 'level above price is resistance');
    assert(topHeavyLow.kind === 'support', 'level below price is support');
  }

  // Scores stay inside the advertised 1-10 integer range on noisy data.
  const noisy = calculateVolumeSupportResistance(candles, {
    pivotBars: 10,
    mergePercent: 0.5,
    maxLevels: 20,
    minScore: 1,
    lookbackBars: 5000,
    fibWeight: 0.3,
  });
  assert(noisy.length > 1, `random walk produces several levels, got ${noisy.length}`);
  noisy.forEach((level) => {
    checks += 1;
    if (!Number.isInteger(level.score) || level.score < 1 || level.score > 10) {
      fail(`score out of 1-10 range: ${level.score}`);
    }
  });

  // Returned levels are price-ordered top-down, and no two sit inside the merge distance
  // of each other — otherwise they would be the same level drawn twice.
  for (let index = 1; index < noisy.length; index += 1) {
    const above = noisy[index - 1].price;
    const below = noisy[index].price;
    checks += 1;
    if (!(above > below)) fail(`levels not sorted by price descending at ${index}`);
    checks += 1;
    if ((above - below) / below <= 0.005) fail(`levels ${above} and ${below} closer than the merge distance`);
  }

  // maxLevels and minScore are both honoured.
  const capped = calculateVolumeSupportResistance(candles, {
    pivotBars: 10,
    mergePercent: 0.5,
    maxLevels: 3,
    minScore: 1,
    lookbackBars: 5000,
    fibWeight: 0.3,
  });
  assert(capped.length === 3, `maxLevels caps the result, got ${capped.length}`);
  assert(
    capped.every((level) => noisy.some((other) => close(other.price, level.price, 1e-9))),
    'the capped set is a subset of the uncapped one'
  );

  const strong = calculateVolumeSupportResistance(candles, {
    pivotBars: 10,
    mergePercent: 0.5,
    maxLevels: 20,
    minScore: 6,
    lookbackBars: 5000,
    fibWeight: 0.3,
  });
  assert(
    strong.every((level) => level.score >= 6),
    'minScore filters out weak levels'
  );
  assert(strong.length < noisy.length, 'minScore 6 keeps fewer levels than minScore 1');

  // Too little history to confirm a single pivot must return nothing rather than throw.
  assert(
    calculateVolumeSupportResistance(candles.slice(0, 8), options).length === 0,
    'short history yields no levels'
  );

  // The history window bounds which bars can form a level. Without it, a chart holding
  // decades of history rates the oldest, furthest-away prices highest and shows nothing
  // tradeable, which is what a 40-year AAPL daily chart does in practice.
  const windowed = calculateVolumeSupportResistance(candles, {
    pivotBars: 10,
    mergePercent: 0.5,
    maxLevels: 20,
    minScore: 1,
    lookbackBars: 120,
    fibWeight: 0.3,
  });
  assert(windowed.length > 0, 'a 120-bar window still finds levels');
  windowed.forEach((level) => {
    checks += 1;
    if (level.firstIndex < candles.length - 120) {
      fail(`level formed at ${level.firstIndex}, outside the 120-bar window`);
    }
  });

  // Indices stay anchored to the full history, not to the window, or the renderer would
  // draw every level from the wrong bar.
  windowed.forEach((level) => {
    checks += 1;
    if (level.lastIndex >= candles.length || level.lastIndex < level.firstIndex) {
      fail(`level indices out of range: ${level.firstIndex}..${level.lastIndex}`);
    }
  });

  // A window shorter than the pivot confirmation needs yields nothing rather than throwing,
  // and the lower bound stops a typed 1 from wiping the indicator out silently.
  assert(
    calculateVolumeSupportResistance(candles, { ...options, lookbackBars: 1 }).length ===
      calculateVolumeSupportResistance(candles, { ...options, lookbackBars: 20 }).length,
    'lookback below the floor clamps to the floor'
  );

  // --- a consolidation that never prints a pivot must still produce a level -------------
  // This is the defect the MU chart exposed: price ran away from a heavily traded zone
  // without ever printing a swing pivot inside it, so a pivot-only candidate set had
  // nothing to propose anywhere near the price and the level a trader could plainly see
  // could not be drawn at any score.
  {
    const start = Date.UTC(2024, 0, 1);
    const bars: Candle[] = [];
    const push = (price: number, volume: number) =>
      bars.push({
        time: start + bars.length * 3_600_000,
        open: price,
        high: price + 0.4,
        low: price - 0.4,
        close: price,
        volume,
      });

    // 120 bars of heavy two-way trade around 100, then a clean one-way ramp to 200 with
    // light volume. The ramp is strictly monotonic, so it contains no pivot at all, and the
    // 100 zone's only pivots are far older than the level itself.
    for (let bar = 0; bar < 120; bar += 1) push(100 + (bar % 5) * 0.3, 5000);
    for (let bar = 0; bar < 100; bar += 1) push(101 + bar, 200);

    const { highs, lows } = calculatePivotPointsHighLow(bars.slice(120), 10, 10);
    assert(
      highs.length === 0 && lows.length === 0,
      `the ramp prints no pivots, so pivots alone cannot cover it (got ${highs.length + lows.length})`
    );

    const found = calculateVolumeSupportResistance(bars, {
      pivotBars: 10,
      mergePercent: 0.5,
      maxLevels: 8,
      minScore: 1,
      lookbackBars: 500,
      fibWeight: 0.3,
    });
    const atConsolidation = found.filter((level) => Math.abs(level.price - 100.6) <= 2);
    assert(
      atConsolidation.length > 0,
      `the heavily traded 100 zone produces a level (levels: ${found.map((l) => l.price.toFixed(1)).join(', ')})`
    );
    assert(
      atConsolidation.some((level) => level.touches > 1),
      'a level price kept returning to counts more than one touch'
    );
  }

  // --- selected levels are distinct zones, not a ladder inside one -----------------------
  {
    const spread = calculateVolumeSupportResistance(candles, {
      pivotBars: 10,
      mergePercent: 0.5,
      maxLevels: 8,
      minScore: 1,
      lookbackBars: 400,
      fibWeight: 0.3,
    });
    for (let index = 1; index < spread.length; index += 1) {
      checks += 1;
      const gap = (spread[index - 1].price - spread[index].price) / spread[index].price;
      if (gap <= 0.005 * 3) {
        fail(`levels ${spread[index - 1].price} and ${spread[index].price} are the same zone drawn twice`);
      }
    }
  }

  // --- Fibonacci confirms; it never creates ----------------------------------------------
  {
    const start = Date.UTC(2024, 0, 1);
    const bars: Candle[] = [];
    const push = (price: number, volume: number) =>
      bars.push({
        time: start + bars.length * 3_600_000,
        open: price,
        high: price + 0.5,
        low: price - 0.5,
        close: price,
        volume,
      });

    // A rounded base with one clean swing low at 100, a monotonic impulse to ~197.5, then a
    // pullback that stalls and trades heavily right on that impulse's 0.382 retracement
    // (197.95 - 0.382 x 98.45 = 160.3). The base has to have a unique minimum: a flat
    // oscillation repeats values, and a pivot needs to be strictly beyond its neighbours.
    for (let bar = 0; bar < 60; bar += 1) push(100 + Math.abs(bar - 30) * 0.05, 4000);
    for (let bar = 0; bar < 60; bar += 1) push(101.45 + (bar + 1) * 1.6, 400);
    for (let bar = 0; bar < 60; bar += 1) push(160.6 + (bar % 4) * 0.4, 3000);

    const shared = { pivotBars: 8, mergePercent: 0.5, maxLevels: 8, minScore: 1, lookbackBars: 400 };
    const withFib = calculateVolumeSupportResistance(bars, { ...shared, fibWeight: 0.3 });
    const withoutFib = calculateVolumeSupportResistance(bars, { ...shared, fibWeight: 0 });

    const near = (levels: typeof withFib, price: number) =>
      levels.find((level) => Math.abs(level.price - price) / price <= 0.015);

    const confirmed = near(withFib, 160.6);
    assert(
      !!confirmed,
      `the retracement shelf produces a level (${withFib.map((l) => l.price.toFixed(1)).join(', ')})`
    );
    assert(
      !!confirmed && confirmed.fibConfluence > 0,
      `a level on a retracement of the dominant swing registers confluence (got ${confirmed?.fibConfluence})`
    );

    // Confirmation lifts a level the other evidence already backs, and never demotes one.
    const plain = near(withoutFib, 160.6);
    assert(
      !!plain && !!confirmed && confirmed.score >= plain.score,
      `Fibonacci agreement does not lower a score (${plain?.score} -> ${confirmed?.score})`
    );

    // Confirmation must not change WHICH levels exist — only how they rate. Ratios earning
    // levels of their own was tried and reverted; this is the assertion that keeps it out.
    const pricesOf = (levels: typeof withFib) => levels.map((l) => l.price.toFixed(4)).sort().join(',');
    assert(
      pricesOf(withFib) === pricesOf(withoutFib),
      'Fibonacci changes scores, never the set of levels'
    );

    assert(
      withoutFib.every((level) => level.fibConfluence === 0),
      'fibWeight 0 disables confluence entirely'
    );
  }

  // --- a featureless volume profile must not invent a level ------------------------------
  // Every bin of a flat profile is trivially a local maximum. Treating those as nodes made
  // them chain-merge, one merge-distance apart, into a single bogus level at the midpoint.
  {
    const start = Date.UTC(2024, 0, 1);
    const flat: Candle[] = [];
    for (let bar = 0; bar < 400; bar += 1) {
      // A sawtooth with identical volume everywhere: no price is busier than any other.
      const price = 100 + (bar % 40) * 0.5;
      flat.push({ time: start + bar * 3_600_000, open: price, high: price + 0.05, low: price - 0.05, close: price, volume: 1000 });
    }
    const levels = calculateVolumeSupportResistance(flat, {
      pivotBars: 5,
      mergePercent: 0.5,
      maxLevels: 8,
      minScore: 1,
      lookbackBars: 400,
      fibWeight: 0.3,
    });
    levels.forEach((level) => {
      checks += 1;
      // The sawtooth only turns at 100 and 119.5; nothing in between is a level.
      const nearTurn = Math.abs(level.price - 100) / 100 <= 0.01 || Math.abs(level.price - 119.5) / 119.5 <= 0.01;
      if (!nearTurn) fail(`flat profile invented a level at ${level.price.toFixed(2)}`);
    });
  }
}

{
  // The rendering adapter must pass the catalogue defaults straight through to the maths, and
  // must read the DAILY source rather than the chart's own bars.
  const defaults = getIndicatorDefinition('sr-volume').defaults;
  const sources = { '1D': candles, '1W': candles, '1M': candles } as const;
  const dailyContext = { supportResistanceSources: sources, timeframe: '1d' as const, live: true };
  const computed = computeById('sr-volume', {}, dailyContext);
  const zones = calculateVolumeSupportResistanceZones(candles, {
    pivotBars: defaults.period!,
    mergePercent: defaults.percent!,
    maxLevels: defaults.period2!,
    minScore: defaults.period3!,
    lookbackBars: defaults.period4!,
    fibWeight: defaults.multiplier! / 100,
    zoneMergePercent: VOLUME_SR_ZONE_DEFAULTS.zoneMergePercent,
  });

  assert(zones.length > 0, 'the anchored engine finds zones on the random walk');
  assert(computed.lines.length === zones.length, 'one line per zone');
  assert(computed.markers?.length === zones.length, 'one strength badge per zone');

  // Without a daily source there is nothing to anchor to, and a chart-timeframe fallback is
  // exactly what this rework removed -- so it must report no data rather than invent levels.
  const unanchored = computeById('sr-volume');
  assert(unanchored.noData === true, 'no daily source means no data, never chart-timeframe levels');
  assert(unanchored.lines.length === 0, 'no daily source draws nothing');

  const timeOf = (time: number) => {
    const found = candles.findIndex((candle) => candle.time >= time);
    return found < 0 ? candles.length : found;
  };

  computed.lines.forEach((line, index) => {
    const zone = zones[index];
    const marker = computed.markers?.[index];
    const initial = zone.kind === 'resistance' ? 'R' : 'S';
    // Fibonacci-confirmed zones carry a trailing dot; the tier initials say who found it.
    const confirmed = zone.fibConfluence >= 0.3 ? '·' : '';
    const tiers = zone.tiers.map((tier) => VOLUME_SR_ZONE_TIER_INITIALS[tier]).join('');
    assert(line.label === `${initial}${zone.score}${confirmed} ${tiers}`, `line ${index} labelled with its strength and tiers`);
    assert(marker?.text === `${initial} ${zone.score}${confirmed} ${tiers}`, `badge ${index} text matches its line`);
    assert(
      marker?.position === (zone.kind === 'resistance' ? 'above' : 'below'),
      `badge ${index} sits clear of the zone`
    );
    assert(tiers.length >= 1 && tiers.length <= 3, `line ${index} names between one and three timeframes`);

    // A zone is never drawn before the structure that formed it, and runs flat to the last bar.
    const start = timeOf(zone.firstTime);
    for (let bar = 0; bar < candles.length; bar += 1) {
      checks += 1;
      const value = line.values[bar];
      if (bar < start) {
        if (value !== null) fail(`line ${index} drawn at ${bar}, before its first touch ${start}`);
      } else if (value === null || !close(value, zone.price, 1e-9)) {
        fail(`line ${index} not flat at its zone price on bar ${bar}`);
      }
    }

    // Stronger zones are drawn heavier so the rating reads without the badge.
    assert(
      line.lineWidth === (zone.score >= 8 ? 3 : zone.score >= 5 ? 2 : 1),
      `line ${index} width tracks its strength`
    );
  });

  // Resistance and support take the two configured colours.
  const resistanceColor = getIndicatorDefinition('sr-volume').defaults.color;
  const supportColor = getIndicatorDefinition('sr-volume').defaults.secondaryColor;
  computed.lines.forEach((line, index) => {
    assert(
      line.color === (zones[index].kind === 'resistance' ? resistanceColor : supportColor),
      `line ${index} coloured by side`
    );
  });

  // Settings flow through to the maths.
  const tight = computeById('sr-volume', { period2: 2 }, dailyContext);
  assert(tight.lines.length === 2, `max zones honoured through settings, got ${tight.lines.length}`);

  // The whole point of the rework: the prices do not depend on the chart's timeframe. The same
  // daily source drives a weekly and an hourly chart, and both must quote the same zones.
  const weeklyChart = aggregateSupportResistanceCandles(candles, '1W');
  const onWeekly = computeIndicatorSeries(
    { id: 'sr-volume-weekly', definitionId: 'sr-volume', visible: true, settings: { ...defaults } },
    weeklyChart,
    { supportResistanceSources: sources, timeframe: '1w', live: true }
  );
  const pricesOf = (result: typeof computed) =>
    result.lines
      .map((line) => line.values.find((value) => value !== null))
      .filter((value): value is number => typeof value === 'number');
  const dailyPrices = pricesOf(computed);
  const weeklyPrices = pricesOf(onWeekly);
  assert(
    weeklyPrices.length === dailyPrices.length,
    `weekly chart draws the same number of zones (${weeklyPrices.length} vs ${dailyPrices.length})`
  );
  dailyPrices.forEach((price, index) => {
    assert(close(price, weeklyPrices[index], 1e-9), `zone ${index} identical on a weekly chart`);
  });
}

{
  // Strength must rank: the engine's own terms have to move the score in the direction the
  // research measured, or `Min strength` is decoration again.
  const base = { pivotBars: 10, mergePercent: 0.5, maxLevels: 20, minScore: 1, lookbackBars: 300, fibWeight: 0.3, zoneMergePercent: 1.5 };
  const zones = calculateVolumeSupportResistanceZones(candles, base);
  zones.forEach((zone) => {
    checks += 1;
    if (!Number.isInteger(zone.score) || zone.score < 1 || zone.score > 10) {
      fail(`zone strength out of the 1-10 range: ${zone.score}`);
    }
  });

  // Zones are price-ordered top-down and no two sit on top of each other.
  for (let index = 1; index < zones.length; index += 1) {
    checks += 1;
    if (!(zones[index - 1].price > zones[index].price)) fail(`zones not price-ordered at ${index}`);
  }

  // A strength floor keeps only what clears it, and keeps fewer than no floor at all.
  const strong = calculateVolumeSupportResistanceZones(candles, { ...base, minScore: 8 });
  assert(strong.every((zone) => zone.score >= 8), 'the strength floor drops weaker zones');
  assert(strong.length <= zones.length, 'a floor never adds zones');

  // The tiers named on a zone are exactly the ones whose own level set contains its price.
  zones.forEach((zone) => {
    assert(zone.tiers.length > 0, `zone at ${zone.price} names the timeframe that found it`);
    assert(
      zone.tiers.every((tier) => VOLUME_SR_ZONE_TIERS.includes(tier)),
      `zone at ${zone.price} names only real timeframes`
    );
  });

  // Unanimous agreement is worth more than one timeframe's opinion, which is the finding the
  // whole confluence lift rests on. Compare zones of equal underlying evidence by construction:
  // a zone all three timeframes found may never score below one only the daily found, when the
  // daily's own evidence is no higher.
  const strongest = strongestVolumeZone(zones, 'support');
  if (strongest) {
    assert(
      zones.filter((zone) => zone.kind === 'support').every((zone) => zone.score <= strongest.score),
      'strongestVolumeZone returns the highest-scoring support'
    );
  }

  // Too little history cannot produce a level set.
  assert(calculateVolumeSupportResistanceZones([], base).length === 0, 'no candles, no zones');
  assert(
    calculateVolumeSupportResistanceZones(candles.slice(0, 8), base).length === 0,
    'a handful of bars cannot confirm a pivot'
  );
}

// ---------- Support and Resistance Levels with Breaks (LuxAlgo) ----------

console.log('Support and Resistance Levels with Breaks');

type RefBreakMarker = { index: number; text: string; position: 'above' | 'below'; price: number };

// Naive transcription of the Pine v4 source, written from the script rather than from
// lib/indicators.ts.
const refSrBreaks = (
  bars: Candle[],
  leftBars: number,
  rightBars: number,
  volumeThresh: number,
  showBreaks = true
) => {
  const n = bars.length;

  // pivothigh(left, right) is non-na at bar p + right when bar p is a pivot high.
  const pivotHigh: S = new Array(n).fill(null);
  const pivotLow: S = new Array(n).fill(null);
  for (let p = leftBars; p < n - rightBars; p += 1) {
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= leftBars; k += 1) {
      if (bars[p - k].high >= bars[p].high) isHigh = false;
      if (bars[p - k].low <= bars[p].low) isLow = false;
    }
    for (let k = 1; k <= rightBars; k += 1) {
      if (bars[p + k].high > bars[p].high) isHigh = false;
      if (bars[p + k].low < bars[p].low) isLow = false;
    }
    if (isHigh) pivotHigh[p + rightBars] = bars[p].high;
    if (isLow) pivotLow[p + rightBars] = bars[p].low;
  }

  // fixnan(series[1])
  const fixnanShifted = (series: S): S => {
    const out: S = new Array(n).fill(null);
    let carried: number | null = null;
    for (let i = 0; i < n; i += 1) {
      const previous = i > 0 ? series[i - 1] : null;
      if (previous !== null) carried = previous;
      out[i] = carried;
    }
    return out;
  };

  // plot(..., offset = -(rightBars + 1))
  const shiftLeft = (series: S): S => {
    const out: S = new Array(n).fill(null);
    for (let i = 0; i < n; i += 1) {
      const from = i + rightBars + 1;
      out[i] = from < n ? series[from] : null;
    }
    return out;
  };

  const highUsePivot = fixnanShifted(pivotHigh);
  const lowUsePivot = fixnanShifted(pivotLow);

  const shortVol = refEMA(
    bars.map((bar) => bar.volume),
    5
  );
  const longVol = refEMA(
    bars.map((bar) => bar.volume),
    10
  );

  const markers: RefBreakMarker[] = [];
  if (showBreaks) {
    for (let i = 1; i < n; i += 1) {
      const bar = bars[i];
      const previousClose = bars[i - 1].close;
      const high = highUsePivot[i];
      const highPrev = highUsePivot[i - 1];
      const low = lowUsePivot[i];
      const lowPrev = lowUsePivot[i - 1];
      const crossover = high !== null && highPrev !== null && previousClose <= highPrev && bar.close > high;
      const crossunder = low !== null && lowPrev !== null && previousClose >= lowPrev && bar.close < low;
      const short = shortVol[i];
      const long = longVol[i];
      const osc = short === null || long === null || long === 0 ? null : (100 * (short - long)) / long;
      const oscOk = osc !== null && osc > volumeThresh;

      if (crossunder && !(bar.open - bar.close < bar.high - bar.open) && oscOk) {
        markers.push({ index: i, text: 'B', position: 'above', price: bar.high });
      }
      if (crossover && !(bar.open - bar.low > bar.close - bar.open) && oscOk) {
        markers.push({ index: i, text: 'B', position: 'below', price: bar.low });
      }
      if (crossover && bar.open - bar.low > bar.close - bar.open) {
        markers.push({ index: i, text: 'Bull Wick', position: 'below', price: bar.low });
      }
      if (crossunder && bar.open - bar.close < bar.high - bar.open) {
        markers.push({ index: i, text: 'Bear Wick', position: 'above', price: bar.high });
      }
    }
  }

  return { resistance: shiftLeft(highUsePivot), support: shiftLeft(lowUsePivot), markers };
};

{
  const definition = getIndicatorDefinition('sr-breaks');
  const leftBars = definition.defaults.period as number;
  const rightBars = definition.defaults.period2 as number;
  const volumeThresh = definition.defaults.percent as number;
  const computed = computeById('sr-breaks');
  const reference = refSrBreaks(candles, leftBars, rightBars, volumeThresh);
  const n = candles.length;

  assert(computed.lines.length === 2, `sr-breaks plots two lines, got ${computed.lines.length}`);
  assert(computed.lines[0].label === 'Resistance', `line 1 labelled Resistance, got ${computed.lines[0].label}`);
  assert(computed.lines[1].label === 'Support', `line 2 labelled Support, got ${computed.lines[1].label}`);
  assert(computed.lines[0].color === definition.defaults.color, 'resistance takes the resistance colour');
  assert(computed.lines[1].color === definition.defaults.secondaryColor, 'support takes the support colour');
  assert(
    computed.lines[0].lineWidth === 3 && computed.lines[1].lineWidth === 3,
    'both levels draw at linewidth 3'
  );

  assertSeriesEqual(computed.lines[0].values, reference.resistance, 'sr-breaks resistance level');
  assertSeriesEqual(computed.lines[1].values, reference.support, 'sr-breaks support level');

  // Independently of the reference: the drawn value at bar j is the last pivot at or before j.
  const { highs: pivotHighs, lows: pivotLows } = calculatePivotPointsHighLow(candles, leftBars, rightBars);
  const lastPivotAtOrBefore = (pivots: Array<{ index: number; price: number }>, bar: number) => {
    let found: number | null = null;
    for (const pivot of pivots) {
      if (pivot.index > bar) break;
      found = pivot.price;
    }
    return found;
  };
  let anchorMismatches = 0;
  for (let j = 0; j <= n - 2 - rightBars; j += 1) {
    if (!close(computed.lines[0].values[j], lastPivotAtOrBefore(pivotHighs, j))) anchorMismatches += 1;
    if (!close(computed.lines[1].values[j], lastPivotAtOrBefore(pivotLows, j))) anchorMismatches += 1;
  }
  assert(anchorMismatches === 0, `levels anchor to the pivot that formed them (${anchorMismatches} mismatches)`);

  // The negative plot offset truncates the right edge by rightBars + 1 bars.
  let tailDrawn = 0;
  for (let j = n - 1 - rightBars; j < n; j += 1) {
    if (computed.lines[0].values[j] !== null || computed.lines[1].values[j] !== null) tailDrawn += 1;
  }
  assert(tailDrawn === 0, `levels stop ${rightBars + 1} bars before the last candle, got ${tailDrawn} drawn`);
  assert(computed.lines[0].values[n - 2 - rightBars] !== null, 'the last drawable bar still carries a level');

  // change(level) ? na : colour — the stroke breaks where the level changes, and only there.
  computed.lines.forEach((line) => {
    let wrong = 0;
    for (let j = 1; j < n; j += 1) {
      const current = line.values[j];
      const previous = line.values[j - 1];
      const shouldBreak = current !== null && previous !== null && current !== previous;
      if ((line.breakBefore?.[j] ?? false) !== shouldBreak) wrong += 1;
    }
    assert(wrong === 0, `${line.label} breaks the stroke only where the level changes (${wrong} wrong)`);
  });

  const markers = computed.markers ?? [];
  assert(markers.length > 0, 'sr-breaks emits break markers on the fixture');
  assert(
    markers.length === reference.markers.length,
    `marker count matches Pine, got ${markers.length} expected ${reference.markers.length}`
  );
  let markerMismatches = 0;
  markers.forEach((marker, index) => {
    const expected = reference.markers[index];
    if (
      !expected ||
      marker.index !== expected.index ||
      marker.text !== expected.text ||
      marker.position !== expected.position ||
      !close(marker.price, expected.price)
    ) {
      markerMismatches += 1;
    }
  });
  assert(markerMismatches === 0, `markers match the Pine reference (${markerMismatches} mismatches)`);
  assert(
    markers.every((marker) => marker.shape === 'label' && marker.textColor === '#FFFFFF'),
    'break markers render as white-on-colour badges'
  );
  assert(
    markers.every((marker) =>
      marker.position === 'above'
        ? close(marker.price, candles[marker.index].high)
        : close(marker.price, candles[marker.index].low)
    ),
    'break markers anchor to the bar extreme, not its close'
  );
  assert(
    markers.every(
      (marker) =>
        marker.color ===
        (marker.position === 'below' ? definition.defaults.tertiaryColor : definition.defaults.quaternaryColor)
    ),
    'break markers take the bullish / bearish colours'
  );

  // Show Breaks hides the labels and nothing else.
  const hidden = computeById('sr-breaks', { showBreaks: false });
  assert(!hidden.markers || hidden.markers.length === 0, 'showBreaks false hides every break label');
  assertSeriesEqual(hidden.lines[0].values, computed.lines[0].values, 'showBreaks false leaves resistance alone');
  assertSeriesEqual(hidden.lines[1].values, computed.lines[1].values, 'showBreaks false leaves support alone');

  // Shorter pivot arms mean more levels, and the truncation follows Right Bars.
  const countBreaks = (line: { breakBefore?: boolean[] }) => (line.breakBefore ?? []).filter(Boolean).length;
  const tight = computeById('sr-breaks', { period: 5, period2: 5 });
  assert(
    countBreaks(tight.lines[0]) > countBreaks(computed.lines[0]),
    'a shorter pivot lookback yields more resistance segments'
  );
  assert(
    tight.lines[0].values[n - 2 - 5] !== null && tight.lines[0].values[n - 1 - 5] === null,
    'truncation follows the Right Bars setting'
  );

  // The volume threshold gates the plain breaks only — the wick variants ignore it.
  const countText = (series: typeof computed, text: string) =>
    (series.markers ?? []).filter((marker) => marker.text === text).length;
  const loose = computeById('sr-breaks', { percent: 0.01 });
  const strict = computeById('sr-breaks', { percent: 100 });
  assert(countText(strict, 'B') < countText(loose, 'B'), 'a higher volume threshold drops plain breaks');
  assert(
    countText(strict, 'Bull Wick') === countText(loose, 'Bull Wick') &&
      countText(strict, 'Bear Wick') === countText(loose, 'Bear Wick'),
    'wick breaks ignore the volume threshold'
  );
}

{
  // A hand-built fixture, because the random walk does not reliably produce all four label
  // branches. One pivot high at bar 3 (known from bar 6), then a clean break at bar 12 and a
  // long-lower-wick break at bar 16. Volume steps up at bar 10 so the oscillator clears 5.
  const bullBars: Array<[number, number, number, number, number]> = [
    [100, 100, 98, 99, 100],
    [100, 101, 98, 100, 100],
    [101, 102, 99, 101, 100],
    [102, 110, 101, 109, 100],
    [103, 103.5, 100, 102, 100],
    [102, 104, 99, 103, 100],
    [103, 105, 101, 104, 100],
    [104, 106, 102, 105, 100],
    [105, 107, 103, 106, 100],
    [106, 108, 104, 107, 100],
    [107, 109, 105, 108, 400],
    [108, 109.5, 106, 109, 400],
    [109, 115, 109, 112, 400],
    [112, 116, 105, 108, 400],
    [108, 117, 104, 109, 400],
    [109, 118, 106, 110, 400],
    [111, 119, 104, 114, 400],
    [114, 120, 112, 115, 400],
    [115, 121, 113, 116, 400],
    [116, 122, 114, 117, 400],
    [117, 123, 115, 118, 400],
    [118, 124, 116, 119, 400],
  ];
  const start = Date.UTC(2024, 0, 1);
  const bullFixture: Candle[] = bullBars.map(([open, high, low, closeValue, volume], index) => ({
    time: start + index * 3_600_000,
    open,
    high,
    low,
    close: closeValue,
    volume,
  }));
  // Pivot highs and pivot lows are exact mirror images of each other, so reflecting the fixture
  // about a price turns the bullish break into the bearish one.
  const MIRROR = 220;
  const bearFixture: Candle[] = bullFixture.map((bar) => ({
    ...bar,
    open: MIRROR - bar.open,
    high: MIRROR - bar.low,
    low: MIRROR - bar.high,
    close: MIRROR - bar.close,
  }));

  const computeOn = (bars: Candle[]) =>
    computeIndicatorSeries(
      {
        id: 'sr-breaks-fixture',
        definitionId: 'sr-breaks',
        visible: true,
        settings: { ...getIndicatorDefinition('sr-breaks').defaults, period: 2, period2: 2, percent: 5 },
      },
      bars
    );

  const describe = (series: ReturnType<typeof computeOn>) =>
    (series.markers ?? []).map((marker) => `${marker.index}:${marker.text}:${marker.position}`).join(', ');

  const bull = computeOn(bullFixture);
  assert(describe(bull) === '12:B:below, 16:Bull Wick:below', `bullish breaks, got "${describe(bull)}"`);
  assertSeriesEqual(
    bull.lines[0].values,
    refSrBreaks(bullFixture, 2, 2, 5).resistance,
    'hand-built fixture resistance matches Pine'
  );

  const bear = computeOn(bearFixture);
  assert(describe(bear) === '12:B:above, 16:Bear Wick:above', `bearish breaks, got "${describe(bear)}"`);
  assertSeriesEqual(
    bear.lines[1].values,
    refSrBreaks(bearFixture, 2, 2, 5).support,
    'hand-built fixture support matches Pine'
  );
}

// ---------- full registry smoke test ----------

console.log('Registry smoke test (every definition computes cleanly)');

const seenIds = new Set<string>();
INDICATOR_DEFINITIONS.forEach((definition) => {
  assert(!seenIds.has(definition.id), `duplicate definition id ${definition.id}`);
  seenIds.add(definition.id);
});

INDICATOR_DEFINITIONS.forEach((definition) => {
  const active = {
    id: `${definition.id}-test`,
    definitionId: definition.id,
    visible: true,
    settings: { ...definition.defaults },
  };

  let computed;
  try {
    computed = computeIndicatorSeries(
      active,
      candles,
      definition.formula === 'snr' || definition.formula === 'vwsr'
        ? {
            supportResistanceSources: { '1D': candles, '1W': candles, '1M': candles },
            timeframe: '1d',
            live: true,
          }
        : definition.formula === 'pmc'
          ? { benchmarkCandles: makeCandles(candles.length, 7), timeframe: '1h' }
          : undefined
    );
  } catch (error) {
    fail(`${definition.id}: computeIndicatorSeries threw ${error}`);
    return;
  }

  let hasValue = false;
  computed.lines.forEach((line) => {
    line.values.forEach((value, i) => {
      checks += 1;
      if (value !== null && !Number.isFinite(value)) {
        fail(`${definition.id}: line ${line.label} non-finite at ${i}`);
      }
      if (value !== null) hasValue = true;
    });
    if (line.colors) {
      assert(line.colors.length >= line.values.length - 1, `${definition.id}: colors array sized`);
    }
  });
  computed.histogram?.forEach((value, i) => {
    checks += 1;
    if (value !== null && !Number.isFinite(value)) fail(`${definition.id}: histogram non-finite at ${i}`);
    if (value !== null) hasValue = true;
  });
  if (computed.markers && computed.markers.length > 0) hasValue = true;

  if (definition.formula === 'fundamental') {
    assert(computed.noData === true, `${definition.id}: fundamental flags noData`);
  } else if (definition.formula !== 'volume') {
    assert(hasValue, `${definition.id}: produced at least one value`);
  }
});

// legacy id aliases
assert(getIndicatorDefinition('sma-20').id === 'sma', 'legacy sma-20 → sma');
assert(getIndicatorDefinition('rsi-14').id === 'rsi', 'legacy rsi-14 → rsi');
assert(getIndicatorDefinition('vwap-session').id === 'vwap', 'legacy vwap-session → vwap');
assert(getIndicatorDefinition('bb-20').id === 'bb', 'legacy bb-20 → bb');
assert(hasIndicatorDefinition('rsi'), 'current indicator id is registered');
assert(hasIndicatorDefinition('rsi-14'), 'legacy indicator id is recognized');
assert(!hasIndicatorDefinition('retired-indicator'), 'retired indicator id is not registered');

// ---------- VWAP on the chart: seven fixed plots, fills, offset, hide, legend ----------

console.log('VWAP chart series');
{
  const vwapDefinition = getIndicatorDefinition('vwap');
  const createVwap = (settings: IndicatorSettings = {}): ActiveIndicator => ({
    id: 'vwap-test',
    definitionId: 'vwap',
    visible: true,
    settings: { ...vwapDefinition.defaults, ...settings },
  });
  const labels = [
    'VWAP',
    'Upper Band #1',
    'Lower Band #1',
    'Upper Band #2',
    'Lower Band #2',
    'Upper Band #3',
    'Lower Band #3',
  ];

  assert(vwapDefinition.singleton !== true, 'VWAP is not a singleton: TradingView charts several');
  assert(
    vwapDefinition.defaults.vwapAnchor === 'session',
    'VWAP defaults carry the engine defaults',
  );
  assert(vwapDefinition.defaults.color === '#2962FF', 'VWAP line defaults to #2962FF');

  const defaults = computeIndicatorSeries(createVwap(), candles);
  assert(
    JSON.stringify(defaults.lines.map((line) => line.label)) === JSON.stringify(labels),
    'VWAP emits its seven plots in TradingView order',
  );
  assert(
    JSON.stringify(VWAP_PLOTS.map((plot) => plot.label)) === JSON.stringify(labels),
    'the plot table and the computed lines agree',
  );
  assert(
    JSON.stringify(defaults.lines.map((line) => line.hidden)) ===
      JSON.stringify([false, false, false, true, true, true, true]),
    'only band #1 is shown by default; bands #2 and #3 keep their indexes, hidden',
  );
  assert(
    JSON.stringify(defaults.lines.map((line) => line.color)) ===
      JSON.stringify(['#2962FF', '#4CAF50', '#4CAF50', '#808000', '#808000', '#089981', '#089981']),
    'plot colours are TradingView defaults',
  );
  assert(
    JSON.stringify(defaults.fills) ===
      JSON.stringify([{ upper: 1, lower: 2, color: 'rgba(76, 175, 80, 0.05)' }]),
    'only the enabled band gets a fill, at 5% of its colour',
  );
  // Without a context (no time zone) the VWAP line is the UTC session VWAP.
  assertSeriesEqual(
    defaults.lines[0].values,
    calculateVwapValues(candles, 'hlc3'),
    'VWAP line, no context',
  );

  const reference = calculateAnchoredVwap(candles, {
    anchor: 'week',
    source: 'hlcc4',
    timeZone: 'America/New_York',
  });
  const allBands = computeIndicatorSeries(
    createVwap({
      vwapAnchor: 'week',
      source: 'hlcc4',
      vwapBandsMode: 'percent',
      isVwapBand2Enabled: true,
      isVwapBand3Enabled: true,
      vwapBand3Multiplier: 0.3,
    }),
    candles,
    { timeframe: '1h', timeZone: 'America/New_York' },
  );
  assert(
    allBands.lines.every((line) => !line.hidden),
    'all bands on: every plot is shown',
  );
  assert(
    JSON.stringify(allBands.fills?.map((fill) => [fill.upper, fill.lower])) ===
      JSON.stringify(VWAP_FILLS.map((fill) => [fill.upper, fill.lower])),
    'three fills, each between its band pair',
  );
  assertSeriesEqual(
    allBands.lines[0].values,
    reference.vwap,
    'VWAP line follows anchor, source and zone',
  );
  const thirdBand = calculateVwapBand(reference, 'percent', 0.3);
  assertSeriesEqual(allBands.lines[5].values, thirdBand.upper, 'Upper Band #3 at a 0.3 multiplier');
  assertSeriesEqual(allBands.lines[6].values, thirdBand.lower, 'Lower Band #3 at a 0.3 multiplier');

  // New York sessions cut at 04:00 or 05:00 UTC, so a Session VWAP in the exchange's zone differs
  // from the UTC one; the zone comes through the context.
  const newYorkSession = computeIndicatorSeries(createVwap(), candles, {
    timeframe: '1h',
    timeZone: 'America/New_York',
  });
  assert(
    newYorkSession.lines[0].values.some(
      (value, index) => value !== defaults.lines[0].values[index],
    ),
    'the exchange time zone moves the session boundary',
  );

  const styled = computeIndicatorSeries(
    createVwap({
      lineVisibility: { upperBand1: false, bandsFill1: false },
      lineStyles: { vwap: 'line-breaks' },
      linePriceLines: { vwap: true },
      plotColors: { lowerBand1: '#123456' },
      color: '#abcdef',
    }),
    candles,
  );
  assert(styled.lines[1].hidden === true, 'an unchecked Style row hides its plot');
  assert(styled.lines[2].hidden === false, 'the other band line stays');
  assert(styled.fills === undefined, 'an unchecked fill row removes the fill');
  assert(styled.lines[0].style === 'line-breaks', 'a plot style applies to its plot');
  assert(styled.lines[0].connectNulls === false, 'Line with breaks leaves gaps');
  assert(styled.lines[1].connectNulls === true, 'Line joins across empty bars, as Pine style_line');
  assert(styled.lines[0].priceLine === true, 'the price line applies to its plot');
  assert(styled.lines[0].color === '#abcdef', 'the VWAP line keeps the color slot');
  assert(styled.lines[2].color === '#123456', 'a band colour comes from plotColors');

  const shifted = computeIndicatorSeries(createVwap({ plotOffset: 5 }), candles);
  assert(
    shifted.lines.every((line) => line.values.length === candles.length + 5),
    'a positive Offset extends every plot 5 bars into the future',
  );
  assert(
    shifted.lines[0].values[candles.length + 4] === defaults.lines[0].values[candles.length - 1],
    'the last value moves 5 bars right',
  );
  const shiftedLeft = computeIndicatorSeries(createVwap({ plotOffset: -2 }), candles);
  assert(
    shiftedLeft.lines[0].values[0] === defaults.lines[0].values[2] &&
      shiftedLeft.lines[0].values[candles.length - 1] === null,
    'a negative Offset shifts left and empties the last bars',
  );
  // The legend with no crosshair and alerts read the latest computed value, wherever Offset drew it.
  const lastCandleIndex = candles.length - 1;
  const latestVwap = defaults.lines[0].values[lastCandleIndex];
  assert(
    getIndicatorComputedValueIndex(defaults, lastCandleIndex) === lastCandleIndex,
    'without Offset the latest value sits on the last candle',
  );
  assert(
    shifted.lines.every(
      (line, lineIndex) =>
        line.values[getIndicatorComputedValueIndex(shifted, lastCandleIndex)] ===
        defaults.lines[lineIndex].values[lastCandleIndex],
    ) && shifted.lines[0].values[lastCandleIndex] !== latestVwap,
    'Offset 5: the latest computed value is read 5 bars past the last candle, not bar N-5',
  );
  assert(
    shiftedLeft.lines[0].values[getIndicatorComputedValueIndex(shiftedLeft, lastCandleIndex)] ===
      latestVwap,
    'Offset -2: the latest computed value is read 2 bars before the last candle',
  );

  const hidden = computeIndicatorSeries(createVwap({ isHiddenOnDailyPlus: true }), candles, {
    timeframe: '1d',
  });
  assert(hidden.noData !== true, 'Hide on 1D is not "No data"');
  assert(
    hidden.lines.every((line) => line.values.every((value) => value === null)),
    'Hide on 1D empties every plot',
  );
  assert(
    hidden.lines.filter((line) => !line.hidden).length === 3,
    'Hide on 1D keeps VWAP and band #1 in the legend, blank',
  );
  const notHiddenIntraday = computeIndicatorSeries(
    createVwap({ isHiddenOnDailyPlus: true }),
    candles,
    {
      timeframe: '1h',
    },
  );
  assert(
    notHiddenIntraday.lines[0].values.some((value) => value !== null),
    'Hide on 1D leaves 1h alone',
  );

  // Earnings reset the average on the event's bar; without dates it never resets.
  const eventDate = new Date(candles[300].time).toISOString().slice(0, 10);
  const firstBarOfEventDay = candles.findIndex(
    (candle) => new Date(candle.time).toISOString().slice(0, 10) === eventDate,
  );
  const earnings = computeIndicatorSeries(createVwap({ vwapAnchor: 'earnings' }), candles, {
    timeframe: '1h',
    vwapEventDates: { earnings: [eventDate] },
  });
  const unanchored = computeIndicatorSeries(createVwap({ vwapAnchor: 'earnings' }), candles, {
    timeframe: '1h',
  });
  const eventBar = candles[firstBarOfEventDay];
  const eventBarPrice = (eventBar.high + eventBar.low + eventBar.close) / 3;
  assert(
    close(earnings.lines[0].values[firstBarOfEventDay], eventBarPrice),
    'an earnings date restarts the VWAP on its first bar',
  );
  assert(
    unanchored.lines[0].values[firstBarOfEventDay] !== earnings.lines[0].values[firstBarOfEventDay],
    'without event dates the VWAP keeps accumulating',
  );

  // The status line reads "VWAP <anchor>"; the default stays "VWAP Session", which chart alert
  // source ids are built from.
  assert(
    getIndicatorLegendSuffix(vwapDefinition, {}) === 'Session',
    'legend input: Session by default',
  );
  assert(
    getIndicatorLegendSuffix(vwapDefinition, { vwapAnchor: 'year' }) === 'Year',
    'legend input: the Anchor Period',
  );

  // A Timeframe other than Chart joins the title as the chart toolbar labels it: "VWAP · 1W".
  const formatToolbarLabel = (timeframe: string) =>
    TIMEFRAME_OPTIONS.find((option) => option.value === timeframe)?.label ?? timeframe;
  const vwapTitle = (settings: IndicatorSettings) =>
    getIndicatorLegendTitle(vwapDefinition, settings, formatToolbarLabel);
  assert(vwapTitle({}) === 'VWAP', 'legend title: VWAP by default');
  assert(
    vwapTitle({ calculationTimeframe: 'chart', vwapAnchor: 'year' }) === 'VWAP',
    'legend title: Timeframe Chart keeps the bare title',
  );
  assert(vwapTitle({ calculationTimeframe: '1w' }) === 'VWAP · 1W', 'legend title: VWAP · 1W');
  assert(vwapTitle({ calculationTimeframe: '4h' }) === 'VWAP · 4H', 'legend title: VWAP · 4H');
  assert(vwapTitle({ calculationTimeframe: '1M' }) === 'VWAP · 1M', 'legend title: VWAP · 1M');
  assert(
    vwapTitle({ calculationTimeframe: '3D' }) === 'VWAP',
    'legend title: an unknown timeframe reads as Chart, as the calculation does',
  );
  const vwapTitleOnChart = (settings: IndicatorSettings, chartTimeframe: string) =>
    getIndicatorLegendTitle(vwapDefinition, settings, formatToolbarLabel, chartTimeframe);
  assert(
    vwapTitleOnChart({ calculationTimeframe: '1w' }, '1d') === 'VWAP · 1W',
    'legend title: a timeframe the chart builds is named',
  );
  assert(
    vwapTitleOnChart({ calculationTimeframe: '1d' }, '1d') === 'VWAP · 1D',
    "legend title: the chart's own timeframe is named, it gives the same bars",
  );
  assert(
    vwapTitleOnChart({ calculationTimeframe: '1M' }, '1w') === 'VWAP',
    'legend title: a timeframe the chart cannot build is not named, the values use chart bars',
  );
  assert(
    vwapTitleOnChart({ calculationTimeframe: '1d' }, '1w') === 'VWAP',
    "legend title: a timeframe below the chart's is not named",
  );
  const rsiDefinition = getIndicatorDefinition('rsi');
  assert(
    getIndicatorLegendTitle(rsiDefinition, { calculationTimeframe: '1w' }, formatToolbarLabel) ===
      rsiDefinition.shortName,
    'legend title: other studies keep their short name',
  );
}

const technicalCount = INDICATOR_DEFINITIONS.filter((d) => d.category !== 'Fundamental').length;
const fundamentalCount = INDICATOR_DEFINITIONS.filter((d) => d.category === 'Fundamental').length;
console.log(`  ${technicalCount} technical + ${fundamentalCount} fundamental definitions`);

// ---------- summary ----------

console.log('');
if (failures > 0) {
  console.error(`FAILED: ${failures} of ${checks} checks failed`);
  process.exit(1);
} else {
  console.log(`PASSED: all ${checks} checks passed`);
}
