// Supertrend parity and scanner filter semantics.
//
// The adapter deliberately reuses the chart's built-in Supertrend calculation. These tests
// protect that mapping, the exact-age boundary, and the scanner filter contract that consumes
// the synthetic direction and age columns.
//
// Run: npx -y tsx tests/scanner-supertrend.test.mts

import assert from 'node:assert/strict';

import { calculateSupertrendSeries, type Candle } from '../lib/indicators';
import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_INDICATOR_TIMEFRAMES,
  SCANNER_MAX_SUPERTREND_AGE,
  collectScannerSupertrendRequests,
  isScannerFieldFilter,
  isScannerSupertrendFilterActive,
  matchesScannerFieldFilter,
  normalizeScannerFieldFilters,
  parseScannerPresetDefinition,
  parseScannerSearchParams,
  parseScannerSupertrendAge,
  scannerFilterIdentity,
  scannerSupertrendAgeColumn,
  scannerSupertrendDirectionColumn,
  serializeScannerPresetDefinition,
  stripScannerLocalFilters,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../lib/scanner';
import {
  SCANNER_SUPERTREND_AGE_OVERFLOW,
  SCANNER_SUPERTREND_ATR_PERIOD,
  SCANNER_SUPERTREND_FACTOR,
  requiredSupertrendBars,
  scannerSupertrendEvidence,
  scannerSupertrendValues,
} from '../lib/scannerSupertrend';

const candlesFromPrices = (prices: readonly number[]): Candle[] =>
  prices.map((close, index) => ({
    time: Date.UTC(2024, 0, 1 + index),
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 1_000,
  }));

// Fifteen flat bars establish the initial down direction. Each ten-point rise after that is
// comfortably beyond the chart's upper band, producing one observable flip followed by an
// exact, deterministic number of uptrend candles.
const uptrendWithAge = (age: number): Candle[] =>
  candlesFromPrices([
    ...Array.from({ length: 15 }, () => 100),
    ...Array.from({ length: age }, (_, index) => 110 + index * 10),
  ]);

const scannerRow = (technicals: Record<string, number>): ScannerRow => ({
  id: 'NASDAQ:AAPL',
  symbol: 'AAPL',
  name: 'Apple Inc.',
  assetGroup: 'stocks',
  venue: 'NASDAQ',
  market: 'america',
  currency: 'USD',
  price: 200,
  change: 2,
  changePercent: 1,
  high: 202,
  low: 198,
  volume: 1_000_000,
  quoteVolume: 200_000_000,
  technicals,
});

const supertrendFilter = (overrides: Partial<ScannerFieldFilter> = {}): ScannerFieldFilter => ({
  field: 'supertrend',
  operator: 'is',
  value: 'up',
  timeframe: '1D',
  ...overrides,
});

// --- Chart parity: Pine's -1 means up, while scanner rows expose up as +1 ------------------

const firstUpCandle = uptrendWithAge(1);
const firstUpChart = calculateSupertrendSeries(
  firstUpCandle,
  SCANNER_SUPERTREND_ATR_PERIOD,
  SCANNER_SUPERTREND_FACTOR,
);
assert.equal(firstUpChart.direction.at(-1), -1, 'the chart reports -1 for its uptrend line');
assert.deepEqual(scannerSupertrendValues(firstUpCandle, { timeframe: '1D' }), {
  STD: 1,
  STA: 1,
});

const firstDownCandle = candlesFromPrices([
  ...Array.from({ length: 15 }, () => 100),
  110,
  120,
  130,
  140,
  150,
  100,
]);
const firstDownChart = calculateSupertrendSeries(
  firstDownCandle,
  SCANNER_SUPERTREND_ATR_PERIOD,
  SCANNER_SUPERTREND_FACTOR,
);
assert.equal(firstDownChart.direction.at(-1), 1, 'the chart reports +1 for its downtrend line');
assert.deepEqual(scannerSupertrendValues(firstDownCandle, { timeframe: '1D' }), {
  STD: -1,
  STA: 1,
});

assert.deepEqual(scannerSupertrendValues(uptrendWithAge(7), { timeframe: '1D' }), {
  STD: 1,
  STA: 7,
});

// --- Exact age boundary and unknown history ------------------------------------------------

assert.deepEqual(
  scannerSupertrendValues(uptrendWithAge(SCANNER_MAX_SUPERTREND_AGE), { timeframe: '1D' }),
  { STD: 1, STA: SCANNER_MAX_SUPERTREND_AGE },
  'the one-hundredth candle remains an exact, filterable age',
);
assert.deepEqual(
  scannerSupertrendValues(uptrendWithAge(SCANNER_MAX_SUPERTREND_AGE + 1), {
    timeframe: '1D',
  }),
  { STD: 1, STA: SCANNER_SUPERTREND_AGE_OVERFLOW },
  'an older trend uses the overflow sentinel',
);
assert.deepEqual(
  scannerSupertrendValues(candlesFromPrices(Array.from({ length: 20 }, () => 100)), {
    timeframe: '1D',
  }),
  { STD: -1, STA: SCANNER_SUPERTREND_AGE_OVERFLOW },
  'when no flip is observed, the adapter never claims a false exact age',
);
assert.deepEqual(
  scannerSupertrendValues(
    candlesFromPrices(Array.from({ length: SCANNER_SUPERTREND_ATR_PERIOD - 1 }, () => 100)),
    { timeframe: '1D' },
  ),
  {},
  'history shorter than the ATR period yields no scanner value',
);

assert.equal(requiredSupertrendBars([]), 0);
assert.equal(requiredSupertrendBars([{ timeframe: '1D' }]), 210);
assert.equal(
  requiredSupertrendBars([{ timeframe: '1D' }, { timeframe: '1W' }]),
  210,
  'all requested timeframes share one conservative per-series bar budget',
);

// --- Timeframe keys are isolated ------------------------------------------------------------

const weeklyValues = scannerSupertrendValues(uptrendWithAge(3), { timeframe: '1W' });
assert.deepEqual(weeklyValues, { 'STD|1W': 1, 'STA|1W': 3 });
assert.equal(weeklyValues[scannerSupertrendDirectionColumn('1D')], undefined);
assert.equal(weeklyValues[scannerSupertrendAgeColumn('1D')], undefined);
assert.equal(scannerSupertrendDirectionColumn('60'), 'STD|60');
assert.equal(scannerSupertrendAgeColumn('60'), 'STA|60');

// --- Input validation and persistence identity ---------------------------------------------

for (const [input, expected] of [
  ['1', 1],
  [' 7 ', 7],
  ['100', 100],
  ['', null],
  ['0', null],
  ['1.5', null],
  ['101', null],
  ['one', null],
] as const) {
  assert.equal(
    parseScannerSupertrendAge(input),
    expected,
    `age parser handles ${JSON.stringify(input)}`,
  );
}

const validSupertrendFilters: ScannerFieldFilter[] = [
  supertrendFilter(),
  supertrendFilter({ value: 'down', timeframe: '60' }),
  supertrendFilter({ trendAge: '1' }),
  supertrendFilter({ timeframe: undefined, allTimeframes: true }),
];
for (const filter of validSupertrendFilters) {
  assert.equal(isScannerFieldFilter(filter), true, `${JSON.stringify(filter)} has a valid shape`);
  assert.equal(
    isScannerSupertrendFilterActive(filter),
    true,
    `${JSON.stringify(filter)} is active`,
  );
}

const invalidSupertrendFilters: unknown[] = [
  supertrendFilter({ operator: 'eq' }),
  supertrendFilter({ value: 'sideways' }),
  supertrendFilter({ timeframe: '2H' }),
  supertrendFilter({ trendAge: '0' }),
  supertrendFilter({ trendAge: '101' }),
  supertrendFilter({ trendAge: '1.5' }),
  supertrendFilter({ trendAge: '1', allTimeframes: true }),
  supertrendFilter({ allTimeframes: true }),
  supertrendFilter({ length: '10' }),
  supertrendFilter({ target: 'price' }),
  supertrendFilter({ slopeOperator: 'gt', slopeLookback: '10' }),
  { ...supertrendFilter(), allTimeframes: false },
  { field: 'price', operator: 'gt', value: '10', trendAge: '1' },
];
for (const filter of invalidSupertrendFilters) {
  assert.equal(isScannerFieldFilter(filter), false, `${JSON.stringify(filter)} is rejected`);
}

assert.equal(scannerFilterIdentity(supertrendFilter()), 'supertrend:1D');
assert.equal(scannerFilterIdentity(supertrendFilter({ timeframe: undefined })), 'supertrend:1D');
assert.equal(
  scannerFilterIdentity(supertrendFilter({ value: 'down', timeframe: '60', trendAge: '9' })),
  'supertrend:60',
  'direction and age edit the one chip belonging to a timeframe',
);
assert.equal(
  scannerFilterIdentity(supertrendFilter({ timeframe: undefined, allTimeframes: true })),
  'supertrend:all',
);

const persistedSupertrendFilters: ScannerFieldFilter[] = [
  supertrendFilter({ timeframe: '60', trendAge: '7' }),
  { field: 'supertrend', operator: 'is', value: 'up', allTimeframes: true },
];
const parsedSupertrendQuery = parseScannerSearchParams(
  new URLSearchParams({ filters: JSON.stringify(persistedSupertrendFilters) }),
);
assert.deepEqual(parsedSupertrendQuery.fieldFilters, persistedSupertrendFilters);

const serializedSupertrendPreset = serializeScannerPresetDefinition({
  id: 'supertrend-preset',
  name: 'Supertrend leaders',
  filters: { ...DEFAULT_SCANNER_FILTERS, fieldFilters: persistedSupertrendFilters },
  tableView: 'custom',
  createdAt: 1,
  updatedAt: 1,
});
assert.deepEqual(
  parseScannerPresetDefinition(serializedSupertrendPreset),
  serializedSupertrendPreset,
);

const normalized = normalizeScannerFieldFilters([
  supertrendFilter({ timeframe: '60' }),
  supertrendFilter({ timeframe: '60', value: 'down', trendAge: '4' }),
  supertrendFilter({ timeframe: '1W', value: 'down' }),
  supertrendFilter({ timeframe: undefined, allTimeframes: true }),
  supertrendFilter({ trendAge: '101' }),
]);
assert.deepEqual(
  normalized,
  [
    supertrendFilter({ timeframe: '60' }),
    supertrendFilter({ timeframe: '1W', value: 'down' }),
    supertrendFilter({ timeframe: undefined, allTimeframes: true }),
  ],
  'normalization rejects invalid filters and keeps only the first chip per identity',
);

// --- Local request collection ---------------------------------------------------------------

const requests = collectScannerSupertrendRequests([
  supertrendFilter({ timeframe: '60' }),
  supertrendFilter({ timeframe: '60', trendAge: '3' }),
  supertrendFilter({ timeframe: undefined, allTimeframes: true }),
  supertrendFilter({ timeframe: '1W', trendAge: '0' }),
]);
assert.equal(requests.length, SCANNER_INDICATOR_TIMEFRAMES.length);
assert.deepEqual(
  new Set(requests.map((request) => request.timeframe)),
  new Set(SCANNER_INDICATOR_TIMEFRAMES),
  'all-timeframe alignment expands once to every supported timeframe',
);
assert.deepEqual(collectScannerSupertrendRequests([supertrendFilter({ timeframe: undefined })]), [
  { timeframe: '1D' },
]);
assert.deepEqual(
  collectScannerSupertrendRequests([supertrendFilter({ trendAge: '0' })]),
  [],
  'inactive filters do not trigger historical work',
);

// --- Direction, first-candle, exact-age, and all-timeframe matching -------------------------

const mixedTimeframeRow = scannerRow({
  [scannerSupertrendDirectionColumn('1D')]: 1,
  [scannerSupertrendAgeColumn('1D')]: 1,
  [scannerSupertrendDirectionColumn('60')]: -1,
  [scannerSupertrendAgeColumn('60')]: 4,
  [scannerSupertrendDirectionColumn('1W')]: 1,
  [scannerSupertrendAgeColumn('1W')]: SCANNER_SUPERTREND_AGE_OVERFLOW,
});
assert.equal(matchesScannerFieldFilter(mixedTimeframeRow, supertrendFilter()), true);
assert.equal(
  matchesScannerFieldFilter(mixedTimeframeRow, supertrendFilter({ trendAge: '1' })),
  true,
);
assert.equal(
  matchesScannerFieldFilter(mixedTimeframeRow, supertrendFilter({ trendAge: '2' })),
  false,
);
assert.equal(
  matchesScannerFieldFilter(
    mixedTimeframeRow,
    supertrendFilter({ value: 'down', timeframe: '60', trendAge: '4' }),
  ),
  true,
);
assert.equal(
  matchesScannerFieldFilter(
    mixedTimeframeRow,
    supertrendFilter({ value: 'down', timeframe: '1D' }),
  ),
  false,
  'a value from another timeframe cannot satisfy the filter',
);
assert.equal(
  matchesScannerFieldFilter(
    mixedTimeframeRow,
    supertrendFilter({ value: 'up', timeframe: '1W', trendAge: '100' }),
  ),
  false,
  'the overflow sentinel never masquerades as the maximum exact age',
);
assert.deepEqual(
  scannerSupertrendEvidence(mixedTimeframeRow, [{ timeframe: '60' }, { timeframe: '1W' }]),
  {
    '60': { direction: 'down', candlesSinceFlip: 4 },
    '1W': { direction: 'up', candlesSinceFlip: '100+' },
  },
  'MCP rows expose readable direction and age evidence for every requested timeframe',
);
assert.equal(
  matchesScannerFieldFilter(scannerRow({}), supertrendFilter()),
  false,
  'missing local values cannot pass an active filter',
);

const everyTimeframeUp = Object.fromEntries(
  SCANNER_INDICATOR_TIMEFRAMES.flatMap((timeframe) => [
    [scannerSupertrendDirectionColumn(timeframe), 1],
    [scannerSupertrendAgeColumn(timeframe), 3],
  ]),
);
const allUpFilter = supertrendFilter({ timeframe: undefined, allTimeframes: true });
assert.equal(matchesScannerFieldFilter(scannerRow(everyTimeframeUp), allUpFilter), true);

const oneDown = { ...everyTimeframeUp, [scannerSupertrendDirectionColumn('15')]: -1 };
assert.equal(
  matchesScannerFieldFilter(scannerRow(oneDown), allUpFilter),
  false,
  'one opposing timeframe breaks alignment',
);
const oneMissing = { ...everyTimeframeUp };
delete oneMissing[scannerSupertrendDirectionColumn('1M')];
assert.equal(
  matchesScannerFieldFilter(scannerRow(oneMissing), allUpFilter),
  false,
  'alignment requires a known value on every timeframe',
);

// Supertrend rides in the snapshot, so `STD`/`STA` are on the row before the candidate pass runs
// and the chip has to survive the strip. Only the conditions still rebuilt per scan -- slopes,
// pivot S/R and trend lines -- drop out of it. The input array stays untouched either way, because
// the same filter state is reused for the local pass.
const providerFilter: ScannerFieldFilter = { field: 'price', operator: 'gt', value: '10' };
const supertrendChip = supertrendFilter({ timeframe: '60', trendAge: '2' });
const rebuiltChip: ScannerFieldFilter = {
  field: 'srResistanceDistance',
  operator: 'between',
  value: '0',
  valueTo: '3',
};
const snapshotFilters = [providerFilter, supertrendChip];
assert.deepEqual(stripScannerLocalFilters([...snapshotFilters, rebuiltChip]), snapshotFilters);
assert.deepEqual(snapshotFilters, [providerFilter, supertrendChip]);

console.log('Scanner Supertrend parity and filter semantics passed');
