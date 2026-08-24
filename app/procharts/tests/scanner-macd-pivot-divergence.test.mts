// MACD (pivot) divergence scanner parity: the `macd-divergence` chart indicator's BUY/SELL
// badges, rebuilt from local bars, and the current-bar semantics of the scanner filter.
//
// Run: npx -y tsx tests/scanner-macd-pivot-divergence.test.mts

import assert from 'node:assert/strict';

import {
  calculateMacdDivergenceSignals,
  calculateMacdSeries,
  type Candle,
} from '../lib/indicators';
import {
  SCANNER_INDICATOR_TIMEFRAMES,
  collectScannerMacdDivergenceRequests,
  hasActiveScannerIndicatorFilters,
  isScannerFieldFilter,
  isScannerFieldFilterActive,
  isScannerMacdDivergenceField,
  isScannerMacdFourBarDivergenceField,
  isScannerMacdPivotDivergenceField,
  matchesScannerFieldFilter,
  normalizeScannerFieldFilters,
  resolveScannerMacdDivergenceSignal,
  scannerFilterIdentity,
  scannerMacdDivergenceColumn,
  stripScannerLocalFilters,
  type ScannerFieldFilter,
  type ScannerIndicatorTimeframe,
  type ScannerRow,
} from '../lib/scanner';
import {
  SCANNER_MACD_PIVOT_DIVERGENCE_HISTORY_BARS,
  SCANNER_MACD_PIVOT_DIVERGENCE_MINIMUM_BARS,
  SCANNER_MACD_PIVOT_FAST_PERIOD,
  SCANNER_MACD_PIVOT_LEFT_BARS,
  SCANNER_MACD_PIVOT_MA_TYPE,
  SCANNER_MACD_PIVOT_MAX_LOOKBACK,
  SCANNER_MACD_PIVOT_MIN_LOOKBACK,
  SCANNER_MACD_PIVOT_RIGHT_BARS,
  SCANNER_MACD_PIVOT_SIGNAL_PERIOD,
  SCANNER_MACD_PIVOT_SLOW_PERIOD,
  latestMacdPivotDivergenceValue,
  requiredMacdPivotDivergenceBars,
  scannerMacdPivotDivergenceValues,
} from '../lib/scannerMacdPivotDivergence';
import { INDICATOR_DEFINITIONS } from '../lib/indicators';

const candlesFromCloses = (closes: number[]): Candle[] =>
  closes.map((close, index) => ({
    time: Date.UTC(2024, 0, 1 + index),
    open: close,
    high: close + 0.5,
    low: close - 0.5,
    close,
    volume: 1_000,
  }));

const pivotFilter = (overrides: Partial<ScannerFieldFilter> = {}): ScannerFieldFilter => ({
  field: 'macdDivergence',
  operator: 'is',
  value: 'buy',
  timeframe: '1D',
  ...overrides,
});

const rowWith = (technicals: Record<string, number>): ScannerRow =>
  ({ id: 'STOCK:AAA', symbol: 'AAA', technicals }) as unknown as ScannerRow;

// --- The scanner must screen exactly what the chart draws ----------------------------------

const definition = INDICATOR_DEFINITIONS.find((entry) => entry.id === 'macd-divergence');
assert.ok(definition, 'the macd-divergence indicator is registered');
assert.deepEqual(
  {
    fastPeriod: definition.defaults.fastPeriod,
    slowPeriod: definition.defaults.slowPeriod,
    signalPeriod: definition.defaults.signalPeriod,
    leftBars: definition.defaults.period,
    rightBars: definition.defaults.period2,
    minLookback: definition.defaults.period3,
    maxLookback: definition.defaults.period4,
    maType: definition.defaults.oscillatorMaType,
  },
  {
    fastPeriod: SCANNER_MACD_PIVOT_FAST_PERIOD,
    slowPeriod: SCANNER_MACD_PIVOT_SLOW_PERIOD,
    signalPeriod: SCANNER_MACD_PIVOT_SIGNAL_PERIOD,
    leftBars: SCANNER_MACD_PIVOT_LEFT_BARS,
    rightBars: SCANNER_MACD_PIVOT_RIGHT_BARS,
    minLookback: SCANNER_MACD_PIVOT_MIN_LOOKBACK,
    maxLookback: SCANNER_MACD_PIVOT_MAX_LOOKBACK,
    maType: SCANNER_MACD_PIVOT_MA_TYPE,
  },
  'scanner settings track the chart indicator defaults, so a hit is the badge the chart paints',
);

// --- Current-bar semantics ------------------------------------------------------------------

/**
 * A warm-up drift, a sharp first impulse, a retrace, then a slower second impulse that runs
 * further in price on weaker momentum — the textbook shape of a regular divergence.
 */
const divergenceCloses = (sign: 1 | -1): number[] => {
  const closes: number[] = [];
  for (let index = 0; index < 120; index += 1) closes.push(100 + Math.sin(index / 7) * 0.3);
  for (let index = 0; index < 18; index += 1) closes.push(100 + sign * index * 1.6);
  for (let index = 0; index < 22; index += 1) closes.push(closes.at(-1)! - sign * 1.2);
  for (let index = 0; index < 34; index += 1) closes.push(closes.at(-1)! + sign * 0.95);
  for (let index = 0; index < 10; index += 1) closes.push(closes.at(-1)! - sign * 0.4);
  return closes;
};

/** The bar the pivot's right-hand window closes on, for both synthetic series. */
const CONFIRMING_BAR = 199;

const bullish = candlesFromCloses(divergenceCloses(-1));
const bearish = candlesFromCloses(divergenceCloses(1));

assert.equal(
  latestMacdPivotDivergenceValue(bullish.slice(0, CONFIRMING_BAR + 1)),
  1,
  'a lower price low against a higher MACD low is a buy signal on its confirming bar',
);
assert.equal(
  latestMacdPivotDivergenceValue(bearish.slice(0, CONFIRMING_BAR + 1)),
  -1,
  'a higher price high against a lower MACD high is a sell signal on its confirming bar',
);
assert.equal(
  latestMacdPivotDivergenceValue(bullish.slice(0, CONFIRMING_BAR)),
  0,
  'the bar before confirmation is still forming and must not signal',
);
assert.equal(
  latestMacdPivotDivergenceValue(bullish),
  0,
  'a confirmed signal goes quiet again once newer bars arrive — "signal now" means now',
);

/**
 * Walks each series bar by bar and asserts the scanner value agrees with the indicator's own
 * signal list at every prefix: non-zero only on a bar where a divergence confirms. This is what
 * keeps the scanner chip and the chart badge from ever disagreeing.
 */
const assertCurrentBarParity = (candles: Candle[], label: string) => {
  let confirmations = 0;
  for (let end = SCANNER_MACD_PIVOT_DIVERGENCE_MINIMUM_BARS; end <= candles.length; end += 1) {
    const prefix = candles.slice(0, end);
    const { macd } = calculateMacdSeries(
      prefix.map((candle) => candle.close),
      SCANNER_MACD_PIVOT_FAST_PERIOD,
      SCANNER_MACD_PIVOT_SLOW_PERIOD,
      SCANNER_MACD_PIVOT_SIGNAL_PERIOD,
      SCANNER_MACD_PIVOT_MA_TYPE,
      SCANNER_MACD_PIVOT_MA_TYPE,
    );
    const expected = calculateMacdDivergenceSignals(
      prefix,
      macd,
      SCANNER_MACD_PIVOT_LEFT_BARS,
      SCANNER_MACD_PIVOT_RIGHT_BARS,
      SCANNER_MACD_PIVOT_MIN_LOOKBACK,
      SCANNER_MACD_PIVOT_MAX_LOOKBACK,
    )
      .filter((signal) => signal.confirmedIndex === prefix.length - 1)
      .sort((first, second) => first.toIndex - second.toIndex)
      .at(-1);
    const expectedValue = !expected ? 0 : expected.direction === 'bullish' ? 1 : -1;
    if (expectedValue !== 0) confirmations += 1;
    assert.equal(
      latestMacdPivotDivergenceValue(prefix),
      expectedValue,
      `${label}: bar ${end - 1} must report the indicator's own confirming signal`,
    );
  }
  return confirmations;
};

// The gate matters: a parity walk over a series that never diverges would prove nothing.
assert.ok(
  assertCurrentBarParity(bullish, 'decaying downtrend') > 0,
  'the bullish series must actually produce a divergence',
);
assert.ok(
  assertCurrentBarParity(bearish, 'decaying uptrend') > 0,
  'the bearish series must actually produce a divergence',
);

// A flat series has no pivots at all, so it can never signal.
const flat = candlesFromCloses(Array(400).fill(100));
assert.equal(latestMacdPivotDivergenceValue(flat), 0, 'a flat series never signals');

// --- Bars budget and synthetic columns -------------------------------------------------------

assert.equal(requiredMacdPivotDivergenceBars([]), 0);
assert.equal(
  requiredMacdPivotDivergenceBars([{ field: 'macdDivergence', timeframe: '1D' }]),
  SCANNER_MACD_PIVOT_DIVERGENCE_HISTORY_BARS,
);
assert.ok(
  SCANNER_MACD_PIVOT_DIVERGENCE_HISTORY_BARS > SCANNER_MACD_PIVOT_DIVERGENCE_MINIMUM_BARS,
  'the request must ask for warm-up beyond the bare minimum the calculation accepts',
);

assert.deepEqual(
  scannerMacdPivotDivergenceValues(candlesFromCloses(Array(20).fill(100)), {
    field: 'macdDivergence',
    timeframe: '1D',
  }),
  {},
  'a series too short to judge carries no value rather than a false neutral',
);
assert.deepEqual(
  scannerMacdPivotDivergenceValues(flat, { field: 'macdDivergence', timeframe: '1D' }),
  { MPD: 0 },
  'a resolved series without a latest-bar event carries an explicit neutral value',
);
assert.deepEqual(
  scannerMacdPivotDivergenceValues(flat, { field: 'macdDivergence', timeframe: '60' }),
  { 'MPD|60': 0 },
  'intraday requests use their own synthetic column',
);

const expectedColumns: Record<ScannerIndicatorTimeframe, string> = {
  '1': 'MPD|1',
  '5': 'MPD|5',
  '15': 'MPD|15',
  '30': 'MPD|30',
  '60': 'MPD|60',
  '120': 'MPD|120',
  '240': 'MPD|240',
  '1D': 'MPD',
  '1W': 'MPD|1W',
  '1M': 'MPD|1M',
};
for (const timeframe of SCANNER_INDICATOR_TIMEFRAMES) {
  assert.equal(
    scannerMacdDivergenceColumn('macdDivergence', timeframe),
    expectedColumns[timeframe],
  );
  assert.notEqual(
    scannerMacdDivergenceColumn('macdDivergence', timeframe),
    scannerMacdDivergenceColumn('macdFourBarDivergence', timeframe),
    'the two divergence signals must never share a series key',
  );
}

// --- Field predicates -------------------------------------------------------------------------

assert.equal(isScannerMacdDivergenceField('macdDivergence'), true);
assert.equal(isScannerMacdDivergenceField('macdFourBarDivergence'), true);
assert.equal(isScannerMacdDivergenceField('macd'), false);
assert.equal(isScannerMacdPivotDivergenceField('macdDivergence'), true);
assert.equal(isScannerMacdPivotDivergenceField('macdFourBarDivergence'), false);
assert.equal(isScannerMacdFourBarDivergenceField('macdDivergence'), false);
assert.equal(isScannerMacdFourBarDivergenceField('macdFourBarDivergence'), true);

// --- Filter plumbing ---------------------------------------------------------------------------

assert.equal(isScannerFieldFilter(pivotFilter()), true);
assert.equal(isScannerFieldFilter(pivotFilter({ value: 'up' })), false);
assert.equal(isScannerFieldFilter(pivotFilter({ operator: 'gte' })), false);
assert.equal(isScannerFieldFilter(pivotFilter({ length: '14' })), false);
assert.equal(isScannerFieldFilter(pivotFilter({ timeframe: '2H' })), false);
assert.equal(isScannerFieldFilterActive(pivotFilter()), true);
assert.equal(isScannerFieldFilterActive(pivotFilter({ value: 'sell' })), true);
assert.equal(hasActiveScannerIndicatorFilters([pivotFilter()]), true);

// A pivot chip is resolved after the provider scan, so it is stripped from the provider query.
assert.deepEqual(stripScannerLocalFilters([pivotFilter()]), []);

// Identity separates the two signals, so both can sit on the rail on the same timeframe.
assert.notEqual(
  scannerFilterIdentity(pivotFilter()),
  scannerFilterIdentity(pivotFilter({ field: 'macdFourBarDivergence' })),
);
assert.notEqual(
  scannerFilterIdentity(pivotFilter()),
  scannerFilterIdentity(pivotFilter({ timeframe: '1W' })),
);

const bothSignals = [pivotFilter(), pivotFilter({ field: 'macdFourBarDivergence' })];
assert.deepEqual(
  normalizeScannerFieldFilters(bothSignals),
  bothSignals,
  'the pivot and four-bar chips coexist rather than deduplicating each other',
);
assert.deepEqual(
  normalizeScannerFieldFilters([pivotFilter(), pivotFilter({ value: 'sell' })]),
  [pivotFilter()],
  'one pivot chip per timeframe',
);

// --- Request collection routes each signal to its own backend -----------------------------------

const mixed = [
  pivotFilter(),
  pivotFilter({ timeframe: '1W', value: 'sell' }),
  pivotFilter({ field: 'macdFourBarDivergence', timeframe: '60' }),
];
assert.deepEqual(
  collectScannerMacdDivergenceRequests(mixed, isScannerMacdPivotDivergenceField),
  [
    { field: 'macdDivergence', timeframe: '1D' },
    { field: 'macdDivergence', timeframe: '1W' },
  ],
  'the local path collects only pivot requests',
);
assert.deepEqual(
  collectScannerMacdDivergenceRequests(mixed, isScannerMacdFourBarDivergenceField),
  [{ field: 'macdFourBarDivergence', timeframe: '60' }],
  'the lake path collects only four-bar requests',
);
assert.equal(
  collectScannerMacdDivergenceRequests(mixed).length,
  3,
  'the default collector still sees every divergence request',
);
assert.deepEqual(
  collectScannerMacdDivergenceRequests([pivotFilter({ value: 'nonsense' })], isScannerMacdPivotDivergenceField),
  [],
  'an inactive chip requests no calculation',
);

// --- Row matching -------------------------------------------------------------------------------

assert.equal(resolveScannerMacdDivergenceSignal(rowWith({ MPD: 1 }), 'macdDivergence', '1D'), 'buy');
assert.equal(
  resolveScannerMacdDivergenceSignal(rowWith({ MPD: -1 }), 'macdDivergence', '1D'),
  'sell',
);
assert.equal(
  resolveScannerMacdDivergenceSignal(rowWith({ MPD: 0 }), 'macdDivergence', '1D'),
  undefined,
);
assert.equal(
  resolveScannerMacdDivergenceSignal(rowWith({ M4D: 1 }), 'macdDivergence', '1D'),
  undefined,
  'the pivot filter must not read the four-bar column',
);

assert.equal(matchesScannerFieldFilter(rowWith({ MPD: 1 }), pivotFilter()), true);
assert.equal(matchesScannerFieldFilter(rowWith({ MPD: -1 }), pivotFilter()), false);
assert.equal(
  matchesScannerFieldFilter(rowWith({ MPD: -1 }), pivotFilter({ value: 'sell' })),
  true,
);
assert.equal(matchesScannerFieldFilter(rowWith({ M4D: 1 }), pivotFilter()), false);
assert.equal(
  matchesScannerFieldFilter(rowWith({ 'MPD|1W': 1 }), pivotFilter({ timeframe: '1W' })),
  true,
);
assert.equal(
  matchesScannerFieldFilter(rowWith({ MPD: 1 }), pivotFilter({ timeframe: '1W' })),
  false,
  'a chip reads only its own timeframe',
);

console.log('scanner MACD pivot divergence tests passed');
