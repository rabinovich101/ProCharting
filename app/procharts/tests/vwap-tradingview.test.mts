import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  INDICATOR_SOURCE_OPTIONS,
  calculateVwapValues,
  getSourceValue,
  type Candle,
  type IndicatorSettings,
  type IndicatorSource,
  type Series,
} from '../../../packages/scanner-core/src/indicators.ts';
import {
  VWAP_DEFAULT_SETTINGS,
  aggregateTimeframeCandles,
  calculateAnchoredVwap,
  calculateVwapIndicatorSeries,
  getCalculationTimeframeStatus,
  isDailyOrAboveTimeframe,
  mapTimeframeSeries,
  resolveCalculationTimeframe,
  resolveVwapSettings,
  shiftSeries,
  type VwapAnchor,
  type VwapBandsMode,
  type VwapIndicatorSeries,
} from '../../../packages/scanner-core/src/vwap.ts';

// TradingView's own study output for NVDA 1D, captured from the built-in VWAP (STD;VWAP v46.0).
// Bars are [timeMs, open, high, low, close, volume]; outputs are
// [vwap, upper1, lower1, upper2, lower2, upper3, lower3] per bar, null where TradingView plotted
// nothing.
interface TradingViewVwapInputs {
  hideOnDailyPlus: boolean;
  anchor: VwapAnchor;
  source: IndicatorSource;
  offset: number;
  bandsMode: VwapBandsMode;
  bands: Array<[boolean, number]>;
  timeframe: string;
  waitForTimeframeCloses: boolean;
}

interface TradingViewVwapFixture {
  timeZone: string;
  bars: Array<[number, number, number, number, number, number]>;
  events: { earnings: string[]; dividends: string[] };
  variants: Record<string, { inputs: TradingViewVwapInputs; outputs: Array<number[] | null> }>;
}

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/tradingview-vwap-nvda-1d.json', import.meta.url), 'utf8'),
) as TradingViewVwapFixture;

const NEW_YORK = 'America/New_York';
const nvdaCandles: Candle[] = fixture.bars.map(([time, open, high, low, close, volume]) => ({
  time,
  open,
  high,
  low,
  close,
  volume,
}));

const newYorkDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: NEW_YORK,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const nvdaDates = nvdaCandles.map((candle) => newYorkDateFormatter.format(candle.time));

const toSettings = (inputs: TradingViewVwapInputs): IndicatorSettings => ({
  vwapAnchor: inputs.anchor,
  source: inputs.source,
  plotOffset: inputs.offset,
  vwapBandsMode: inputs.bandsMode,
  isVwapBand1Enabled: inputs.bands[0][0],
  vwapBand1Multiplier: inputs.bands[0][1],
  isVwapBand2Enabled: inputs.bands[1][0],
  vwapBand2Multiplier: inputs.bands[1][1],
  isVwapBand3Enabled: inputs.bands[2][0],
  vwapBand3Multiplier: inputs.bands[2][1],
  calculationTimeframe: inputs.timeframe,
  shouldWaitForTimeframeCloses: inputs.waitForTimeframeCloses,
  isHiddenOnDailyPlus: inputs.hideOnDailyPlus,
});

const computeVariant = (name: string, overrides: IndicatorSettings = {}): VwapIndicatorSeries =>
  calculateVwapIndicatorSeries(
    nvdaCandles,
    { ...toSettings(fixture.variants[name].inputs), ...overrides },
    { timeZone: NEW_YORK, chartTimeframe: '1d', eventDates: fixture.events },
  );

const toColumns = (series: VwapIndicatorSeries): Series[] => [
  series.vwap,
  series.bands[0].upper,
  series.bands[0].lower,
  series.bands[1].upper,
  series.bands[1].lower,
  series.bands[2].upper,
  series.bands[2].lower,
];

/** Index of the first bar on or after `date` (New York), asserting that bar is `date` itself. */
const findComparisonStart = (date: string): number => {
  const index = nvdaDates.findIndex((barDate) => barDate >= date);
  assert.equal(nvdaDates[index], date, `the fixture has a bar on ${date}`);
  return index;
};

const COLUMN_NAMES = ['vwap', 'upper1', 'lower1', 'upper2', 'lower2', 'upper3', 'lower3'];

const assertMatchesTradingView = (name: string, columns: Series[], start: number): void => {
  const outputs = fixture.variants[name].outputs;
  let compared = 0;
  for (let index = start; index < nvdaCandles.length; index += 1) {
    const expected = outputs[index];
    columns.forEach((column, columnIndex) => {
      const actual = column[index];
      const tradingView = expected === null ? null : expected[columnIndex];
      assert.ok(
        actual === tradingView,
        `${name} ${COLUMN_NAMES[columnIndex]} on ${nvdaDates[index]}: ours ${actual}, TradingView ${tradingView}`,
      );
      compared += 1;
    });
  }
  assert.ok(compared > 0);
};

// TradingView computed from history older than the 300 fixture bars, so a period that opened
// before the first bar is not comparable. Each variant is compared from the first anchor boundary
// inside the window, and from there every value must be bit-identical.
const EXACT_VARIANTS: Array<{ name: string; start: string; reason: string }> = [
  { name: 'session', start: '2025-07-18', reason: 'every daily bar is its own session' },
  { name: 'week', start: '2025-07-21', reason: 'first Monday; 2025-07-18 is a Friday' },
  { name: 'month', start: '2025-08-01', reason: 'first month start' },
  { name: 'quarter', start: '2025-10-01', reason: 'first quarter start' },
  { name: 'year', start: '2026-01-02', reason: 'first session of 2026' },
  { name: 'pct', start: '2026-01-02', reason: 'Year anchor, Percentage mode' },
  { name: 'earn', start: '2025-08-27', reason: 'first earnings date in the window' },
  { name: 'div', start: '2025-09-11', reason: 'first dividend date in the window' },
  {
    name: 'tf1w',
    start: '2026-01-09',
    reason: 'Year on weekly bars resets with the week of Jan 5, whose value lands on its Friday',
  },
  {
    name: 'tf1wnogap',
    start: '2026-01-09',
    reason: 'Jan 5-8 carry the Dec 29 week, which accumulates from pre-window history',
  },
];

for (const variant of EXACT_VARIANTS) {
  test(`TradingView oracle: ${variant.name} is bit-identical from ${variant.start} (${variant.reason})`, () => {
    const result = computeVariant(variant.name);
    assertMatchesTradingView(variant.name, toColumns(result), findComparisonStart(variant.start));
  });
}

test('TradingView oracle: the Pine band round trip is what makes the bands exact', () => {
  // `vwap + stdev * mult` differs from TradingView in the last bits on hundreds of values; the
  // script's `(vwap + stdev) - vwap` distance does not.
  const year = computeVariant('year');
  const start = findComparisonStart('2026-01-02');
  const anchored = calculateAnchoredVwap(nvdaCandles, {
    anchor: 'year',
    source: 'hlc3',
    timeZone: NEW_YORK,
  });
  let plainFormMismatches = 0;
  for (let index = start; index < nvdaCandles.length; index += 1) {
    const vwap = anchored.vwap[index] as number;
    const deviation = anchored.stdev[index] as number;
    if (vwap + deviation * 2 !== fixture.variants.year.outputs[index]?.[3])
      plainFormMismatches += 1;
    assert.equal(year.bands[1].upper[index], fixture.variants.year.outputs[index]?.[3]);
  }
  assert.ok(plainFormMismatches > 0, 'the plain form would not have been exact');
});

test('TradingView oracle: off5 shifts the unshifted TradingView values 5 bars into the future', () => {
  assert.equal(fixture.variants.off5.inputs.offset, 5);
  const shifted = computeVariant('off5');
  const unshifted = computeVariant('off5', { plotOffset: 0 });
  const start = findComparisonStart('2026-01-02');
  // TradingView's exported values are unshifted; the offset only moves the plot.
  assertMatchesTradingView('off5', toColumns(unshifted), start);
  toColumns(shifted).forEach((column, columnIndex) => {
    const base = toColumns(unshifted)[columnIndex];
    assert.equal(column.length, nvdaCandles.length + 5);
    assert.deepEqual(column.slice(0, 5), [null, null, null, null, null]);
    for (let index = 0; index < base.length; index += 1) {
      assert.equal(column[index + 5], base[index]);
    }
  });
});

test('TradingView oracle: hide on 1D or above returns nothing on a 1D chart', () => {
  assert.ok(fixture.variants.hide.outputs.every((row) => row === null));
  const result = computeVariant('hide');
  assert.equal(result.isHiddenByTimeframe, true);
  for (const column of toColumns(result)) {
    assert.equal(column.length, nvdaCandles.length);
    assert.ok(column.every((value) => value === null));
  }
});

test('TradingView oracle: decade does not reset at 2026 while year does', () => {
  // TradingView's decade values accumulate from about 2020, which the fixture does not hold, so
  // only the reset behaviour is comparable: no year in the window is a multiple of 10.
  const newYear = findComparisonStart('2026-01-02');
  const decade = computeVariant('decade');
  const year = computeVariant('year');
  const neverReset = calculateAnchoredVwap(nvdaCandles, {
    anchor: 'earnings',
    source: 'hlc3',
    timeZone: NEW_YORK,
  });
  assert.deepEqual(decade.vwap, neverReset.vwap);
  const firstYearBar = calculateAnchoredVwap([nvdaCandles[newYear]], { source: 'hlc3' });
  assert.equal(year.vwap[newYear], firstYearBar.vwap[0]);
  assert.notEqual(decade.vwap[newYear], year.vwap[newYear]);
});

// ---------------------------------------------------------------------------------------------
// Synthetic data. With volume 1, source 'close' and strictly rising integer closes, a bar's VWAP
// equals its own close only on the bar that opens a period.

const createCandle = (time: number, close: number, volume = 1): Candle => ({
  time,
  open: close,
  high: close,
  low: close,
  close,
  volume,
});

const createDailyCandles = (dates: string[]): Candle[] =>
  dates.map((date, index) => createCandle(Date.parse(`${date}T00:00:00Z`), index + 1));

const findPeriodStarts = (candles: Candle[], vwap: Series): number[] =>
  candles.flatMap((candle, index) => (vwap[index] === candle.close ? [index] : []));

const findAnchorStarts = (
  candles: Candle[],
  anchor: VwapAnchor,
  timeZone?: string,
  eventDates?: string[],
): number[] =>
  findPeriodStarts(
    candles,
    calculateAnchoredVwap(candles, { anchor, source: 'close', timeZone, eventDates }).vwap,
  );

test('week anchor: Monday weeks carry across New Year', () => {
  const candles = createDailyCandles([
    '2025-12-26',
    '2025-12-29',
    '2025-12-30',
    '2025-12-31',
    '2026-01-02',
    '2026-01-05',
  ]);
  assert.deepEqual(findAnchorStarts(candles, 'week'), [0, 1, 5]);
  assert.deepEqual(findAnchorStarts(candles, 'year'), [0, 4]);
});

test('quarter anchor: January, April, July and October open quarters', () => {
  const dates = Array.from(
    { length: 12 },
    (_, month) => `2026-${String(month + 1).padStart(2, '0')}-15`,
  );
  assert.deepEqual(findAnchorStarts(createDailyCandles(dates), 'quarter'), [0, 3, 6, 9]);
  assert.deepEqual(
    findAnchorStarts(createDailyCandles(dates), 'month'),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  );
});

test('decade and century anchors reset only when the year becomes a multiple of 10 or 100', () => {
  const decadeYears = ['2027', '2028', '2029', '2030', '2031', '2032'].map(
    (year) => `${year}-06-01`,
  );
  const decadeCandles = createDailyCandles(decadeYears);
  assert.deepEqual(findAnchorStarts(decadeCandles, 'decade'), [0, 3]);
  assert.deepEqual(findAnchorStarts(decadeCandles, 'year'), [0, 1, 2, 3, 4, 5]);
  const centuryYears = ['2098', '2099', '2100', '2101', '2110'].map((year) => `${year}-06-01`);
  const centuryCandles = createDailyCandles(centuryYears);
  assert.deepEqual(findAnchorStarts(centuryCandles, 'century'), [0, 2]);
  assert.deepEqual(findAnchorStarts(centuryCandles, 'decade'), [0, 2, 4]);
});

test('an off-UTC exchange cuts periods on its own date, not the UTC date', () => {
  // Tokyo daily bars keyed at local midnight sit at 15:00 UTC on the previous UTC day.
  const tokyoDates = ['2026-03-27', '2026-03-30', '2026-03-31', '2026-04-01', '2026-04-02'];
  const candles = tokyoDates.map((date, index) =>
    createCandle(Date.parse(`${date}T00:00:00+09:00`), index + 1),
  );
  assert.deepEqual(findAnchorStarts(candles, 'month', 'Asia/Tokyo'), [0, 3]);
  assert.deepEqual(findAnchorStarts(candles, 'week', 'Asia/Tokyo'), [0, 1]);
  assert.deepEqual(findAnchorStarts(candles, 'session', 'Asia/Tokyo'), [0, 1, 2, 3, 4]);
  // Read in UTC, April 1 is still March and Monday is still the previous Sunday's week.
  assert.deepEqual(findAnchorStarts(candles, 'month'), [0, 4]);
  assert.deepEqual(findAnchorStarts(candles, 'week'), [0, 2]);
});

test('session anchor on intraday bars follows the exchange date across DST', () => {
  // New York hourly bars across the 2026-03-08 spring-forward and the following midnight.
  const times = [
    '2026-03-07T23:00:00-05:00',
    '2026-03-08T00:00:00-05:00',
    '2026-03-08T01:00:00-05:00',
    '2026-03-08T03:00:00-04:00',
    '2026-03-08T23:00:00-04:00',
    '2026-03-09T00:00:00-04:00',
  ];
  const candles = times.map((time, index) => createCandle(Date.parse(time), index + 1));
  assert.deepEqual(findAnchorStarts(candles, 'session', NEW_YORK), [0, 1, 5]);
});

test('event anchors: a weekend event lands on the next bar, several events open one period', () => {
  const candles = createDailyCandles([
    '2026-03-05',
    '2026-03-06',
    '2026-03-09',
    '2026-03-10',
    '2026-03-11',
    '2026-03-16',
    '2026-03-17',
  ]);
  // Saturday 03-07 opens a period on Monday 03-09; 03-12 and 03-14 both fall before 03-16.
  const dividends = ['2026-03-14', '2026-03-07', '2026-03-12'];
  assert.deepEqual(findAnchorStarts(candles, 'dividends', undefined, dividends), [0, 2, 5]);
  // Events up to the first bar change nothing, and without events the average never resets.
  assert.deepEqual(findAnchorStarts(candles, 'earnings', undefined, ['2026-01-01', '2026-03-05']), [
    0,
  ]);
  assert.deepEqual(findAnchorStarts(candles, 'splits'), [0]);
  assert.deepEqual(findAnchorStarts(candles, 'splits', undefined, ['not a date', '2026-3-10']), [
    0,
  ]);
});

test('zero-volume bars: no value until volume arrives, unchanged while none trades', () => {
  const candles = [
    createCandle(Date.UTC(2026, 0, 5), 10, 0),
    createCandle(Date.UTC(2026, 0, 6), 11, 0),
    createCandle(Date.UTC(2026, 0, 7), 12, 2),
    createCandle(Date.UTC(2026, 0, 8), 13, 0),
    createCandle(Date.UTC(2026, 0, 9), 16, 2),
  ];
  const { vwap, stdev } = calculateAnchoredVwap(candles, { anchor: 'week', source: 'close' });
  assert.deepEqual(vwap, [null, null, 12, 12, 14]);
  assert.deepEqual(stdev, [null, null, 0, 0, 2]);
  const sessions = calculateAnchoredVwap(candles, { anchor: 'session', source: 'close' });
  assert.deepEqual(sessions.vwap, [null, null, 12, null, 16]);
});

test('empty input returns empty series', () => {
  assert.deepEqual(calculateAnchoredVwap([]), { vwap: [], stdev: [] });
  const result = calculateVwapIndicatorSeries([], { plotOffset: 5, calculationTimeframe: '1w' });
  assert.deepEqual(toColumns(result), [[], [], [], [], [], [], []]);
  assert.equal(result.isHiddenByTimeframe, false);
});

test('without any context the VWAP line equals the legacy UTC session VWAP bit for bit', () => {
  const crypto = Array.from({ length: 72 }, (_, index) => ({
    time: Date.UTC(2026, 8, 20, 18) + index * 3_600_000,
    open: 100 + Math.sin(index),
    high: 101 + Math.sin(index) + (index % 5) / 7,
    low: 99 + Math.sin(index) - (index % 3) / 11,
    close: 100 + Math.cos(index),
    volume: 1_000 + ((index * 37) % 101),
  }));
  for (const candles of [nvdaCandles, crypto]) {
    const result = calculateVwapIndicatorSeries(candles, {});
    assert.deepEqual(result.vwap, calculateVwapValues(candles, 'hlc3'));
    assert.equal(result.isHiddenByTimeframe, false);
    assert.equal(result.calculationTimeframe, null);
  }
});

test('hlcc4 is (H + L + C + C) / 4 and is offered after ohlc4', () => {
  const candle: Candle = { time: 0, open: 1, high: 8, low: 2, close: 5, volume: 1 };
  assert.equal(getSourceValue(candle, 'hlcc4'), (8 + 2 + 5 + 5) / 4);
  assert.deepEqual(INDICATOR_SOURCE_OPTIONS.slice(-2), ['ohlc4', 'hlcc4']);
});

test('timeframe helpers: 1D or above, and which calculation timeframes aggregate', () => {
  for (const timeframe of ['1d', '1D', 'D', '1w', '1W', '1M', '12M']) {
    assert.equal(isDailyOrAboveTimeframe(timeframe), true, timeframe);
  }
  for (const timeframe of ['1m', '5m', '1h', '4h', '12h', 'chart', '']) {
    assert.equal(isDailyOrAboveTimeframe(timeframe), false, timeframe);
  }
  assert.equal(resolveCalculationTimeframe('chart', '1d'), null);
  assert.equal(resolveCalculationTimeframe('1W', '1d'), '1W');
  assert.equal(resolveCalculationTimeframe('4h', '1h'), '4h');
  // A Monday week can hold the 1st of the next month, so a month cannot be built from weeks.
  assert.equal(resolveCalculationTimeframe('1M', '1w'), null);
  assert.equal(resolveCalculationTimeframe('1M', '1d'), '1M');
  assert.equal(resolveCalculationTimeframe('1h', '1d'), null);
  assert.equal(resolveCalculationTimeframe('1d', '1d'), null);
  assert.equal(resolveCalculationTimeframe('3D', '1h'), null);
  assert.equal(resolveCalculationTimeframe('1w', undefined), '1w');
});

test('settings: sparse or foreign values resolve to TradingView defaults', () => {
  assert.deepEqual(resolveVwapSettings({}), {
    anchor: 'session',
    source: 'hlc3',
    plotOffset: 0,
    bandsMode: 'stdev',
    bands: [
      { isEnabled: true, multiplier: 1 },
      { isEnabled: false, multiplier: 2 },
      { isEnabled: false, multiplier: 3 },
    ],
    calculationTimeframe: 'chart',
    shouldWaitForTimeframeCloses: true,
    isHiddenOnDailyPlus: false,
  });
  const foreign = resolveVwapSettings({
    vwapAnchor: 'fortnight' as VwapAnchor,
    vwapBandsMode: 'atr' as VwapBandsMode,
    plotOffset: 2.6,
    vwapBand2Multiplier: -1,
    calculationTimeframe: '3D',
  });
  assert.equal(foreign.anchor, 'session');
  assert.equal(foreign.bandsMode, 'stdev');
  assert.equal(foreign.plotOffset, 3);
  assert.equal(foreign.bands[1].multiplier, 0);
  assert.equal(foreign.calculationTimeframe, 'chart');
  // Pine's Offset has no minimum: negative shifts left. The bound only caps the allocation.
  assert.equal(resolveVwapSettings({ plotOffset: -4 }).plotOffset, -4);
  assert.equal(resolveVwapSettings({ plotOffset: -9000 }).plotOffset, -500);
  assert.equal(resolveVwapSettings({ plotOffset: 9000 }).plotOffset, 500);
  // An unknown source is the documented default, not getSourceValue's close fallback.
  assert.equal(resolveVwapSettings({ source: 'volume' as IndicatorSource }).source, 'hlc3');
  assert.equal(resolveVwapSettings({ source: 'hlcc4' }).source, 'hlcc4');
  // Any finite multiplier from 0 is valid; 0.5 is only the stepper's increment.
  assert.equal(resolveVwapSettings({ vwapBand1Multiplier: 0.3 }).bands[0].multiplier, 0.3);
  assert.equal(VWAP_DEFAULT_SETTINGS.source, 'hlc3');
});

test('hide on 1D or above tests the calculation timeframe, not only the chart', () => {
  const candles = createDailyCandles(['2026-03-02', '2026-03-03', '2026-03-04']);
  const hidden = { isHiddenOnDailyPlus: true };
  const isHidden = (settings: IndicatorSettings, chartTimeframe?: string): boolean =>
    calculateVwapIndicatorSeries(candles, settings, { chartTimeframe }).isHiddenByTimeframe;
  assert.equal(isHidden(hidden, '1d'), true);
  assert.equal(isHidden(hidden, '1h'), false);
  assert.equal(isHidden({ ...hidden, calculationTimeframe: '1d' }, '1h'), true);
  assert.equal(isHidden({ ...hidden, calculationTimeframe: '1w' }, '1d'), true);
  assert.equal(isHidden({ ...hidden, calculationTimeframe: '1h' }, '1d'), true);
  assert.equal(isHidden(hidden), false);
  assert.equal(isHidden({ calculationTimeframe: '1w' }, '1d'), false);
});

test('mapping: a bucket shows on its last chart bar; the final bar shows its forming bucket', () => {
  const values: Series = [10, 20, 30];
  assert.deepEqual(mapTimeframeSeries(values, [0, 0, 0, 1, 1, 2], true), [
    null,
    null,
    10,
    null,
    20,
    30,
  ]);
  assert.deepEqual(mapTimeframeSeries(values, [0, 0, 0, 1, 1, 2], false), [
    null,
    null,
    10,
    10,
    20,
    30,
  ]);
  assert.deepEqual(mapTimeframeSeries(values, [0, 0, 1, 1, 2, 2], true), [
    null,
    10,
    null,
    20,
    null,
    30,
  ]);
  assert.deepEqual(mapTimeframeSeries(values, [0, 0, 1, 1, 2, 2], false), [
    null,
    10,
    10,
    20,
    20,
    30,
  ]);
});

test('offset: a positive shift extends into the future, a negative one empties the last bars', () => {
  assert.deepEqual(shiftSeries([1, 2, 3], 2), [null, null, 1, 2, 3]);
  assert.deepEqual(shiftSeries([1, null, 3], 0), [1, null, 3]);
  assert.deepEqual(shiftSeries([], 3), []);
  assert.deepEqual(shiftSeries([1, 2, 3, 4], -1), [2, 3, 4, null]);
  assert.deepEqual(shiftSeries([1, 2, 3], -5), [null, null, null]);
  assert.deepEqual(shiftSeries([], -2), []);
});

test('offset: a negative Offset moves every plot left and keeps the chart length', () => {
  const unshifted = computeVariant('year');
  const shifted = computeVariant('year', { plotOffset: -3 });
  toColumns(shifted).forEach((column, columnIndex) => {
    const base = toColumns(unshifted)[columnIndex];
    assert.equal(column.length, nvdaCandles.length);
    for (let index = 0; index < nvdaCandles.length - 3; index += 1) {
      assert.equal(column[index], base[index + 3]);
    }
    assert.deepEqual(column.slice(-3), [null, null, null]);
  });
});

test('hidden on 1D: every plot is its own empty array, as long as the shifted plot', () => {
  const hidden = computeVariant('hide', { plotOffset: 4 });
  const columns = toColumns(hidden);
  assert.equal(new Set(columns).size, columns.length, 'no two plots share an array');
  for (const column of columns) {
    assert.equal(column.length, nvdaCandles.length + 4);
    assert.ok(column.every((value) => value === null));
  }
  columns[0][0] = 1;
  assert.equal(columns[1][0], null, 'writing one plot leaves the others alone');
  assert.equal(computeVariant('hide', { plotOffset: -4 }).vwap.length, nvdaCandles.length);
});

const createThirtyMinuteSession = (date: string, offsetHours: number): Candle[] =>
  Array.from({ length: 13 }, (_, index) =>
    createCandle(
      Date.parse(`${date}T09:30:00-0${offsetHours}:00`) + index * 1_800_000,
      index + 1,
      10 + index,
    ),
  );

const toUtcTimes = (candles: Candle[]): string[] =>
  candles.map((candle) => new Date(candle.time).toISOString().slice(11, 16));

test('aggregation: US stock hours count from 09:30; 4h floors that hour in UTC like the lake', () => {
  const session = createThirtyMinuteSession('2026-06-01', 4);
  const rule = { timeZone: NEW_YORK, sessionOpenMinutes: 570 };
  const hourly = aggregateTimeframeCandles(session, '1h', rule);
  assert.ok(hourly);
  assert.deepEqual(toUtcTimes(hourly.candles), [
    '13:30',
    '14:30',
    '15:30',
    '16:30',
    '17:30',
    '18:30',
    '19:30',
  ]);
  const fourHour = aggregateTimeframeCandles(session, '4h', rule);
  assert.ok(fourHour);
  assert.deepEqual(toUtcTimes(fourHour.candles), ['12:00', '16:00']);
  // The 16:00 UTC half hour belongs to the 15:30 session hour, so it joins the 12:00 bucket.
  assert.equal(fourHour.bucketIndexes[5], 0);
  assert.equal(fourHour.bucketIndexes[6], 1);
  assert.deepEqual(
    fourHour.candles.map((candle) => candle.volume),
    [10 + 11 + 12 + 13 + 14 + 15, 16 + 17 + 18 + 19 + 20 + 21 + 22],
  );
  // Winter time moves the session to 14:30 UTC; hours still start on the half hour.
  const winter = aggregateTimeframeCandles(createThirtyMinuteSession('2026-01-05', 5), '1h', rule);
  assert.equal(toUtcTimes(winter?.candles ?? [])[0], '14:30');
});

test('aggregation: crypto hours are UTC epoch floors and weeks start Monday 00:00 UTC', () => {
  const hourly = Array.from({ length: 30 }, (_, index) =>
    createCandle(Date.UTC(2026, 5, 7, 20) + index * 3_600_000, index + 1),
  );
  const rule = { timeZone: 'Etc/UTC' };
  const fourHour = aggregateTimeframeCandles(hourly, '4h', rule);
  assert.deepEqual(toUtcTimes(fourHour?.candles ?? []).slice(0, 3), ['20:00', '00:00', '04:00']);
  const daily = aggregateTimeframeCandles(hourly, '1d', rule);
  assert.deepEqual(
    daily?.candles.map((candle) => candle.volume),
    [4, 24, 2],
  );
  const weekly = aggregateTimeframeCandles(hourly, '1w', rule);
  // 2026-06-07 is a Sunday: its bars close one week, Monday opens the next.
  assert.deepEqual(weekly?.bucketOpenDays, [
    Date.UTC(2026, 5, 1) / 86_400_000,
    Date.UTC(2026, 5, 8) / 86_400_000,
  ]);
  assert.equal(aggregateTimeframeCandles(hourly, '3D', rule), null);
});

test('calculation timeframe: a week opened by a holiday Monday still belongs to that Monday', () => {
  // 2027-05-31 is Memorial Day and the last day of May. Weekly bars are keyed at the Monday, so
  // that week is May's, and a month anchor on weekly bars restarts with the week of June 7.
  const dates = [
    '2027-05-24',
    '2027-05-28',
    '2027-06-01',
    '2027-06-04',
    '2027-06-07',
    '2027-06-08',
  ];
  const candles = dates.map((date, index) =>
    createCandle(Date.parse(`${date}T09:30:00-04:00`), index + 1),
  );
  const weekly = aggregateTimeframeCandles(candles, '1w', { timeZone: NEW_YORK });
  assert.deepEqual(weekly?.bucketIndexes, [0, 0, 1, 1, 2, 2]);
  assert.equal(weekly?.bucketOpenDays[1], Date.UTC(2027, 4, 31) / 86_400_000);
  const result = calculateVwapIndicatorSeries(
    candles,
    {
      vwapAnchor: 'month',
      source: 'close',
      calculationTimeframe: '1w',
      shouldWaitForTimeframeCloses: false,
    },
    { timeZone: NEW_YORK, chartTimeframe: '1d' },
  );
  // Weekly closes 2, 4 and 6 at volume 2: the May 31 week continues May's average, June 7 opens
  // June.
  assert.deepEqual(result.vwap, [null, 2, 2, 3, 3, 6]);
});

// ---------------------------------------------------------------------------------------------
// Multi-hour chart bars (phase A review, D1) and non-nesting pairs (D2).

const STOCK_RULE = { timeZone: NEW_YORK, sessionOpenMinutes: 570 };
const HOUR_MS = 3_600_000;

/** Regular-session 30-minute bars for each date, with distinct prices and volumes per bar. */
const createSessionBars = (dates: string[], utcOffsetHours: number): Candle[] =>
  dates.flatMap((date, dayIndex) =>
    Array.from({ length: 13 }, (_, index) => {
      const close = 100 + dayIndex * 7 + Math.sin(index) * 3;
      return {
        time: Date.parse(`${date}T09:30:00-0${utcOffsetHours}:00`) + index * 1_800_000,
        open: close - 0.5,
        high: close + 1 + (index % 3) / 4,
        low: close - 1 - (index % 2) / 5,
        close,
        volume: 100 + dayIndex * 50 + index * 13,
      };
    }),
  );

/**
 * The market-data service's native multi-hour stock bars: regular-session hours counted from
 * 09:30, each floored to the bar length in UTC (services/market-data/src/upstream/stocks.ts).
 */
const buildNativeStockBars = (sessionBars: Candle[], hours: number): Candle[] => {
  const sessionHours = aggregateTimeframeCandles(sessionBars, '1h', STOCK_RULE);
  assert.ok(sessionHours);
  const durationMs = hours * HOUR_MS;
  const buckets: Candle[] = [];
  for (const hour of sessionHours.candles) {
    const time = Math.floor(hour.time / durationMs) * durationMs;
    const last = buckets.at(-1);
    if (last && last.time === time) {
      last.high = Math.max(last.high, hour.high);
      last.low = Math.min(last.low, hour.low);
      last.close = hour.close;
      last.volume += hour.volume;
    } else {
      buckets.push({ ...hour, time });
    }
  }
  return buckets;
};

const SUMMER_DATES = ['2026-06-01', '2026-06-02'];
const WINTER_DATES = ['2026-01-05', '2026-01-06'];

for (const [season, dates, utcOffsetHours] of [
  ['summer', SUMMER_DATES, 4],
  ['winter', WINTER_DATES, 5],
] as const) {
  test(`aggregation: native 4h stock bars build the native 8h and 12h bars (${season})`, () => {
    const session = createSessionBars([...dates], utcOffsetHours);
    const fourHour = buildNativeStockBars(session, 4);
    for (const hours of [8, 12]) {
      const aggregated = aggregateTimeframeCandles(fourHour, `${hours}h`, STOCK_RULE, '4h');
      assert.ok(aggregated);
      assert.deepEqual(aggregated.candles, buildNativeStockBars(session, hours), `${hours}h`);
    }
    const eightHour = buildNativeStockBars(session, 8);
    // Two 8h bars a day, at 08:00 and 16:00 UTC; one 12h bar a day, at 12:00 UTC.
    assert.deepEqual(toUtcTimes(eightHour), ['08:00', '16:00', '08:00', '16:00']);
    assert.deepEqual(toUtcTimes(buildNativeStockBars(session, 12)), ['12:00', '12:00']);
    // 30-minute and 1h chart bars still reach the same 8h bars through the 09:30 session hour.
    for (const [chartTimeframe, bars] of [
      ['30m', session],
      ['1h', aggregateTimeframeCandles(session, '1h', STOCK_RULE)?.candles ?? []],
    ] as const) {
      assert.deepEqual(
        aggregateTimeframeCandles(bars, '8h', STOCK_RULE, chartTimeframe)?.candles,
        eightHour,
        chartTimeframe,
      );
    }
  });
}

test('aggregation: Week VWAP on a 4h stock chart at Timeframe 8h equals it on native 8h bars', () => {
  const session = createSessionBars(SUMMER_DATES, 4);
  const fourHour = buildNativeStockBars(session, 4);
  const settings: IndicatorSettings = {
    vwapAnchor: 'week',
    calculationTimeframe: '8h',
    shouldWaitForTimeframeCloses: true,
  };
  const context = { timeZone: NEW_YORK, sessionOpenMinutes: 570, chartTimeframe: '4h' };
  const onFourHour = calculateVwapIndicatorSeries(fourHour, settings, context);
  const onNative = calculateAnchoredVwap(buildNativeStockBars(session, 8), {
    anchor: 'week',
    source: 'hlc3',
    timeZone: NEW_YORK,
  });
  // Each 4h pair closes one 8h bar, whose value lands on the pair's second bar.
  assert.deepEqual(
    onFourHour.vwap.filter((value) => value !== null),
    onNative.vwap,
  );
  assert.equal(onFourHour.vwap.length, fourHour.length);
});

test('calculation timeframe: only nesting pairs are offered', () => {
  const status = getCalculationTimeframeStatus;
  assert.equal(status('chart', '1h'), 'chart');
  assert.equal(status('8h', '4h'), 'available');
  assert.equal(status('12h', '4h'), 'available');
  assert.equal(status('8h', '1h'), 'available');
  assert.equal(status('4h', '30m'), 'available');
  assert.equal(status('1d', '12h'), 'available');
  assert.equal(status('1w', '4h'), 'available');
  assert.equal(status('1w', '1d'), 'available');
  assert.equal(status('1M', '1d'), 'available');
  assert.equal(status('1M', '8h'), 'available');
  // An 8h bar at 08:00 UTC runs across the 12:00 UTC boundary of a 12h bar.
  assert.equal(status('12h', '8h'), 'not-nesting');
  assert.equal(status('1M', '1w'), 'not-nesting');
  assert.equal(status('4h', '4h'), 'not-above-chart');
  assert.equal(status('1h', '1d'), 'not-above-chart');
  assert.equal(status('1w', '1M'), 'not-above-chart');
  assert.equal(status('3D', '1h'), 'unsupported');
  assert.equal(status('1w', undefined), 'available');
  // A refused pair computes on the chart's own bars.
  const candles = createDailyCandles(['2026-06-26', '2026-06-29', '2026-07-01', '2026-07-06']);
  const refused = calculateVwapIndicatorSeries(
    candles,
    { calculationTimeframe: '1M', vwapAnchor: 'year', source: 'close' },
    { chartTimeframe: '1w' },
  );
  assert.equal(refused.calculationTimeframe, null);
});
