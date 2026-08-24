// MACD four-bar divergence scanner parity and current-bar filter semantics.
//
// Run: npx -y tsx tests/scanner-macd-divergence.test.mts

import assert from 'node:assert/strict';

import type { Candle } from '../lib/indicators';
import {
  isLakeCandleBatchResultForRequest,
  isLakeMacdDivergenceScreenResultForRequest,
  parseLakeCandleBatchPayload,
  parseLakeMacdDivergenceScreenPayload,
} from '../lib/market-data';
import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_INDICATOR_TIMEFRAMES,
  collectScannerMacdDivergenceRequests,
  hasActiveScannerIndicatorFilters,
  isScannerFieldFilter,
  isScannerFieldFilterActive,
  matchesScannerFieldFilter,
  normalizeScannerFieldFilters,
  parseScannerPresetDefinition,
  parseScannerSearchParams,
  scannerFilterIdentity,
  scannerMacdDivergenceColumn,
  serializeScannerPresetDefinition,
  stripScannerLocalFilters,
  type ScannerFieldFilter,
  type ScannerIndicatorTimeframe,
  type ScannerRow,
} from '../lib/scanner';
import {
  SCANNER_MACD_DIVERGENCE_HISTORY_BARS,
  aggregateCanonicalTwoHourCandles,
  isScannerMacdCandleFresh,
  latestMacdFourBarDivergenceValue,
  requiredMacdDivergenceBars,
  scannerMacdCanonicalStockSymbol,
  scannerMacdDivergenceValues,
} from '../lib/scannerMacdDivergence';
import { MACD_FOUR_BAR_DIVERGENCE_ALGORITHM_VERSION } from '../../../packages/proscript/src/macd-four-bar-divergence';

const makeCandles = (lows: number[], highs = lows.map((low) => low + 20)): Candle[] =>
  lows.map((low, index) => ({
    time: Date.UTC(2024, 0, 1 + index),
    open: low + 2,
    high: highs[index]!,
    low,
    close: low + 3,
    volume: 1_000,
  }));

const divergenceFilter = (overrides: Partial<ScannerFieldFilter> = {}): ScannerFieldFilter => ({
  field: 'macdFourBarDivergence',
  operator: 'is',
  value: 'buy',
  timeframe: '1D',
  ...overrides,
});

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

// --- Confirmation timing, direction, and non-repainting -----------------------------------

const bullishHistogram = [null, -8, -7, -6, -5, 1, 1, 1, 1, -4, -3, -2, -1];
const bullishLows = [50, 104, 103, 102, 101, 110, 110, 110, 110, 100, 99, 97, 98];
assert.equal(
  latestMacdFourBarDivergenceValue(makeCandles(bullishLows), bullishHistogram),
  1,
  'a bullish divergence confirming on the latest bar is a buy signal',
);
assert.equal(
  latestMacdFourBarDivergenceValue(makeCandles([...bullishLows, 90]), [...bullishHistogram, -0.5]),
  0,
  'the same non-repainting marker is no longer a signal on the following bar',
);

const bearishHistogram = [8, 7, 6, 5, -1, -1, -1, -1, 4, 3, 2, 0];
const bearishHighs = [97, 98, 99, 100, 90, 90, 90, 90, 101, 104, 102, 104];
assert.equal(
  latestMacdFourBarDivergenceValue(
    makeCandles(
      bearishHighs.map((high) => high - 20),
      bearishHighs,
    ),
    bearishHistogram,
  ),
  -1,
  'a bearish divergence confirming on the latest bar is a sell signal',
);

assert.equal(requiredMacdDivergenceBars([]), 0);
assert.equal(
  requiredMacdDivergenceBars([{ field: 'macdFourBarDivergence', timeframe: '1D' }]),
  SCANNER_MACD_DIVERGENCE_HISTORY_BARS,
);
assert.deepEqual(
  scannerMacdDivergenceValues(makeCandles(Array(20).fill(100)), {
    field: 'macdFourBarDivergence',
    timeframe: '1D',
  }),
  {},
);
assert.deepEqual(
  scannerMacdDivergenceValues(makeCandles(Array(60).fill(100)), {
    field: 'macdFourBarDivergence',
    timeframe: '1D',
  }),
  { M4D: 0 },
  'a resolved series without a latest-bar event carries an explicit neutral value',
);
const expectedColumns: Record<ScannerIndicatorTimeframe, string> = {
  '1': 'M4D|1',
  '5': 'M4D|5',
  '15': 'M4D|15',
  '30': 'M4D|30',
  '60': 'M4D|60',
  '120': 'M4D|120',
  '240': 'M4D|240',
  '1D': 'M4D',
  '1W': 'M4D|1W',
  '1M': 'M4D|1M',
};
for (const timeframe of SCANNER_INDICATOR_TIMEFRAMES) {
  assert.equal(
    scannerMacdDivergenceColumn('macdFourBarDivergence', timeframe),
    expectedColumns[timeframe],
  );
}
assert.deepEqual(
  scannerMacdDivergenceValues(makeCandles(Array(60).fill(100)), {
    field: 'macdFourBarDivergence',
    timeframe: '60',
  }),
  { 'M4D|60': 0 },
  'intraday requests use their own synthetic column',
);

// --- Canonical batch histories and 2-hour derivation --------------------------------------

assert.equal(
  scannerMacdCanonicalStockSymbol({ id: 'STOCK:BRK-B', symbol: 'BRK.B' }),
  'BRK-B',
  'the persisted symbol comes from the canonical stock id rather than the display symbol',
);
assert.equal(scannerMacdCanonicalStockSymbol({ id: 'NASDAQ:AAPL', symbol: 'aapl' }), 'AAPL');
assert.equal(scannerMacdCanonicalStockSymbol({ id: 'STOCK:?', symbol: '?' }), null);

const batchAsOf = Date.UTC(2026, 7, 21, 19, 30);
const batchNewerTime = batchAsOf + 60 * 60 * 1_000;
const validBatchPayload = {
  venue: 'stocks',
  interval: '1h',
  asOf: batchAsOf,
  coverage: 1,
  requested: 3,
  series: [
    {
      symbol: 'BRK-B',
      latestTime: batchAsOf,
      candles: [[batchAsOf, 100, 103, 99, 102, 1_000]],
    },
    {
      symbol: 'NEW',
      latestTime: batchNewerTime,
      candles: [[batchNewerTime, 102, 105, 101, 104, 1_100]],
    },
    { symbol: 'OLD', latestTime: null, candles: [] },
  ],
};
assert.deepEqual(parseLakeCandleBatchPayload(validBatchPayload), validBatchPayload);
assert.equal(
  isLakeCandleBatchResultForRequest(validBatchPayload, {
    venue: 'stocks',
    symbols: ['BRK-B', 'NEW', 'OLD'],
    interval: '1h',
    limit: 1,
  }),
  true,
);
assert.equal(
  isLakeCandleBatchResultForRequest(validBatchPayload, {
    venue: 'stocks',
    symbols: ['OLD', 'NEW', 'BRK-B'],
    interval: '1h',
    limit: 1,
  }),
  false,
  'a response with the right count but the wrong requested order fails closed',
);
assert.equal(
  isLakeCandleBatchResultForRequest(validBatchPayload, {
    venue: 'stocks',
    symbols: ['BRK-B', 'NEW', 'OLD'],
    interval: '1h',
    limit: 0,
  }),
  false,
  'a response cannot exceed the request candle limit',
);
for (const malformed of [
  { ...validBatchPayload, coverage: 3 },
  { ...validBatchPayload, coverage: 0 },
  { ...validBatchPayload, asOf: null, coverage: 1 },
  {
    ...validBatchPayload,
    series: [
      { ...validBatchPayload.series[0], latestTime: batchAsOf - 1 },
      validBatchPayload.series[1],
      validBatchPayload.series[2],
    ],
  },
  {
    ...validBatchPayload,
    series: [
      {
        ...validBatchPayload.series[0],
        candles: [[batchAsOf, 100, 101, 99, 102, 1_000]],
      },
      validBatchPayload.series[1],
      validBatchPayload.series[2],
    ],
  },
  {
    ...validBatchPayload,
    series: [validBatchPayload.series[0], validBatchPayload.series[0], validBatchPayload.series[2]],
  },
  { ...validBatchPayload, asOf: null, coverage: 0 },
]) {
  assert.equal(parseLakeCandleBatchPayload(malformed), null, 'malformed batch data fails closed');
}

const screenSettledEndTime = batchNewerTime;
const validScreenPayload = {
  schemaVersion: 1,
  algorithmVersion: MACD_FOUR_BAR_DIVERGENCE_ALGORITHM_VERSION,
  scanComplete: true,
  timeframe: '1D',
  historyBars: SCANNER_MACD_DIVERGENCE_HISTORY_BARS,
  settledEndTime: screenSettledEndTime,
  candleRevision: 42,
  asOf: batchAsOf,
  diagnosticAsOf: batchNewerTime,
  universe: { version: 'us-stocks-test-v1', hash: 'test-universe-hash', total: 3 },
  coverage: {
    withHistory: 3,
    insufficientBars: 1,
    stale: 0,
    eligible: 2,
    atAsOf: 1,
    evaluated: 2,
    failed: 0,
  },
  values: [
    ['BRK-B', 1],
    ['NEW', 0],
  ],
};
assert.deepEqual(parseLakeMacdDivergenceScreenPayload(validScreenPayload), validScreenPayload);
const parsedScreenPayload = parseLakeMacdDivergenceScreenPayload(validScreenPayload)!;
assert.equal(
  isLakeMacdDivergenceScreenResultForRequest(parsedScreenPayload, {
    timeframe: '1D',
    endTime: screenSettledEndTime,
  }),
  true,
);
assert.equal(
  isLakeMacdDivergenceScreenResultForRequest(parsedScreenPayload, {
    timeframe: '1W',
    endTime: screenSettledEndTime,
  }),
  false,
  'a compact screen for another timeframe fails closed',
);
assert.equal(
  isLakeMacdDivergenceScreenResultForRequest(parsedScreenPayload, {
    timeframe: '1D',
    endTime: screenSettledEndTime - 1,
  }),
  false,
  'a response settled after the requested observation time fails closed',
);

for (const malformed of [
  { ...validScreenPayload, schemaVersion: 2 },
  { ...validScreenPayload, algorithmVersion: 'outdated-detector' },
  { ...validScreenPayload, scanComplete: false },
  { ...validScreenPayload, timeframe: '2H' },
  { ...validScreenPayload, historyBars: SCANNER_MACD_DIVERGENCE_HISTORY_BARS - 1 },
  { ...validScreenPayload, settledEndTime: 0 },
  { ...validScreenPayload, asOf: screenSettledEndTime + 1 },
  { ...validScreenPayload, coverage: { ...validScreenPayload.coverage, withHistory: 4 } },
  {
    ...validScreenPayload,
    coverage: { ...validScreenPayload.coverage, insufficientBars: 0 },
  },
  { ...validScreenPayload, coverage: { ...validScreenPayload.coverage, atAsOf: 3 } },
  { ...validScreenPayload, coverage: { ...validScreenPayload.coverage, failed: 1 } },
  { ...validScreenPayload, values: [['BRK-B', 1]] },
  {
    ...validScreenPayload,
    values: [
      ['BRK-B', 1],
      ['BRK-B', 0],
    ],
  },
  {
    ...validScreenPayload,
    values: [
      ['brk-b', 1],
      ['NEW', 0],
    ],
  },
  {
    ...validScreenPayload,
    values: [
      ['BRK-B', 2],
      ['NEW', 0],
    ],
  },
  { ...validScreenPayload, asOf: null },
]) {
  assert.equal(
    parseLakeMacdDivergenceScreenPayload(malformed),
    null,
    'malformed or partial compact MACD screen data fails closed',
  );
}

const makeHourlyCandles = (times: number[]): Candle[] =>
  times.map((time, index) => ({
    time,
    open: 100 + index,
    high: 102 + index,
    low: 99 + index,
    close: 101 + index,
    volume: 100 + index,
  }));
const hourlyTimes = (year: number, month: number, day: number, firstUtcHour: number) =>
  Array.from({ length: 7 }, (_, index) => Date.UTC(year, month, day, firstUtcHour + index, 30));

const summerHourly = makeHourlyCandles(hourlyTimes(2026, 6, 1, 13));
const summerTwoHour = aggregateCanonicalTwoHourCandles([...summerHourly].reverse());
assert.deepEqual(
  summerTwoHour.map((candle) => candle.time),
  [12, 14, 16, 18].map((hour) => Date.UTC(2026, 6, 1, hour)),
  'summer session candles use the lake higher-hour UTC buckets',
);
assert.deepEqual(summerTwoHour[1], {
  time: Date.UTC(2026, 6, 1, 14),
  open: 101,
  high: 104,
  low: 100,
  close: 103,
  volume: 203,
});
assert.deepEqual(
  aggregateCanonicalTwoHourCandles(summerHourly.slice(0, -1)).map((candle) => candle.time),
  [12, 14, 16].map((hour) => Date.UTC(2026, 6, 1, hour)),
  'a non-edge singleton current bucket is omitted until its partner is settled',
);
assert.deepEqual(
  aggregateCanonicalTwoHourCandles([summerHourly[0]!]).map((candle) => candle.time),
  [Date.UTC(2026, 6, 1, 12)],
  'the summer 09:30 singleton is a complete UTC-bucket session edge',
);
assert.deepEqual(
  aggregateCanonicalTwoHourCandles([summerHourly.at(-1)!]),
  [],
  'the summer 15:30 singleton is omitted because its 14:30 bucket partner is missing',
);

const winterTwoHour = aggregateCanonicalTwoHourCandles(
  makeHourlyCandles(hourlyTimes(2026, 0, 5, 14)),
);
assert.deepEqual(
  winterTwoHour.map((candle) => candle.time),
  [14, 16, 18, 20].map((hour) => Date.UTC(2026, 0, 5, hour)),
  'the normal 15:30 New York session edge remains a completed singleton in winter',
);
const winterHourly = makeHourlyCandles(hourlyTimes(2026, 0, 5, 14));
assert.deepEqual(
  aggregateCanonicalTwoHourCandles([winterHourly[0]!]),
  [],
  'the winter 09:30 singleton is omitted because its 10:30 bucket partner is missing',
);
assert.deepEqual(
  aggregateCanonicalTwoHourCandles([winterHourly.at(-1)!]).map((candle) => candle.time),
  [Date.UTC(2026, 0, 5, 20)],
  'the winter 15:30 singleton remains a complete UTC-bucket session edge',
);

const fridayLastHour = Date.UTC(2026, 0, 2, 20, 30);
assert.equal(
  isScannerMacdCandleFresh('60', fridayLastHour, Date.UTC(2026, 0, 5, 15)),
  true,
  'before Monday first-hour settlement, Friday remains the latest completed hourly session',
);
assert.equal(
  isScannerMacdCandleFresh('60', fridayLastHour, Date.UTC(2026, 0, 5, 16)),
  false,
  'after Monday first-hour settlement, a uniformly stale Friday batch fails closed',
);
assert.equal(
  isScannerMacdCandleFresh('60', Date.UTC(2026, 0, 5, 14, 30), Date.UTC(2026, 0, 5, 16)),
  true,
  'the settled current-session hourly candle is fresh',
);
assert.equal(
  isScannerMacdCandleFresh('1', Date.UTC(2026, 0, 5, 14, 30), Date.UTC(2026, 0, 5, 20)),
  false,
  'an old candle from the right date still fails the open-session age bound',
);
assert.equal(
  isScannerMacdCandleFresh('60', fridayLastHour, Date.UTC(2026, 0, 4, 17)),
  true,
  'weekend scans use the previous weekday session',
);
assert.equal(
  isScannerMacdCandleFresh('1D', Date.UTC(2026, 0, 2, 14, 30), Date.UTC(2026, 0, 5, 21, 10)),
  true,
  'the previous daily candle remains current until the new daily SIP row settles',
);
assert.equal(
  isScannerMacdCandleFresh('1D', Date.UTC(2026, 0, 2, 14, 30), Date.UTC(2026, 0, 5, 21, 20)),
  false,
);
assert.equal(
  isScannerMacdCandleFresh('1W', Date.UTC(2025, 11, 29, 14, 30), Date.UTC(2026, 0, 5)),
  true,
  'the immediately completed weekly period remains current',
);
assert.equal(
  isScannerMacdCandleFresh('1W', Date.UTC(2025, 11, 22, 14, 30), Date.UTC(2026, 0, 5)),
  false,
  'a missing latest completed weekly period fails closed',
);
assert.equal(
  isScannerMacdCandleFresh('1W', Date.UTC(2026, 0, 5, 14, 30), Date.UTC(2026, 0, 9, 21, 20)),
  true,
  'the current weekly period becomes complete after the Friday SIP settlement delay',
);
assert.equal(
  isScannerMacdCandleFresh('1M', Date.UTC(2025, 11, 1, 14, 30), Date.UTC(2026, 0, 5)),
  true,
  'the previous completed monthly period remains current',
);
assert.equal(
  isScannerMacdCandleFresh('1M', Date.UTC(2025, 10, 3, 14, 30), Date.UTC(2026, 0, 5)),
  false,
  'a missing latest completed monthly period fails closed',
);
assert.equal(
  isScannerMacdCandleFresh('1M', Date.UTC(2026, 0, 2, 14, 30), Date.UTC(2026, 0, 30, 21, 20)),
  true,
  'the current monthly period becomes complete after its final weekday session settles',
);

// --- Validation, identity, normalization, and persistence ---------------------------------

for (const filter of [
  ...SCANNER_INDICATOR_TIMEFRAMES.map((timeframe) => divergenceFilter({ timeframe })),
  divergenceFilter({ value: 'sell', timeframe: '60' }),
  divergenceFilter({ timeframe: undefined }),
]) {
  assert.equal(isScannerFieldFilter(filter), true, `${JSON.stringify(filter)} is valid`);
  assert.equal(isScannerFieldFilterActive(filter), true, `${JSON.stringify(filter)} is active`);
}

for (const filter of [
  divergenceFilter({ operator: 'eq' }),
  divergenceFilter({ value: 'bullish' }),
  divergenceFilter({ timeframe: '2H' }),
  divergenceFilter({ length: '12' }),
  divergenceFilter({ target: 'price' }),
  divergenceFilter({ trendAge: '1' }),
  divergenceFilter({ allTimeframes: true }),
  { ...divergenceFilter(), valueTo: '' },
]) {
  assert.equal(isScannerFieldFilter(filter), false, `${JSON.stringify(filter)} is rejected`);
}

assert.equal(scannerFilterIdentity(divergenceFilter()), 'macdFourBarDivergence:1D');
assert.equal(
  scannerFilterIdentity(divergenceFilter({ value: 'sell' })),
  'macdFourBarDivergence:1D',
  'buy and sell edit the same timeframe chip',
);
for (const timeframe of SCANNER_INDICATOR_TIMEFRAMES) {
  assert.equal(
    scannerFilterIdentity(divergenceFilter({ timeframe })),
    `macdFourBarDivergence:${timeframe}`,
  );
}

const normalized = normalizeScannerFieldFilters([
  divergenceFilter(),
  divergenceFilter({ value: 'sell' }),
  divergenceFilter({ value: 'sell', timeframe: '1W' }),
]);
assert.deepEqual(normalized, [
  divergenceFilter(),
  divergenceFilter({ value: 'sell', timeframe: '1W' }),
]);
assert.deepEqual(
  normalizeScannerFieldFilters([divergenceFilter({ timeframe: '2H' })]),
  [],
  'unknown timeframe requests are removed during normalization',
);
const allTimeframeFilters = SCANNER_INDICATOR_TIMEFRAMES.map((timeframe, index) =>
  divergenceFilter({ timeframe, value: index % 2 === 0 ? 'buy' : 'sell' }),
);
assert.deepEqual(normalizeScannerFieldFilters(allTimeframeFilters), allTimeframeFilters);
assert.deepEqual(
  collectScannerMacdDivergenceRequests([
    ...allTimeframeFilters,
    divergenceFilter({ value: 'sell', timeframe: '60' }),
  ]),
  SCANNER_INDICATOR_TIMEFRAMES.map((timeframe) => ({
    field: 'macdFourBarDivergence',
    timeframe,
  })),
  'request collection covers every timeframe and deduplicates by timeframe',
);
assert.equal(
  hasActiveScannerIndicatorFilters([divergenceFilter()]),
  true,
  'the API keeps stock technical-provider semantics for this local indicator event',
);
assert.deepEqual(
  stripScannerLocalFilters([divergenceFilter(), { field: 'price', operator: 'gte', value: '10' }]),
  [{ field: 'price', operator: 'gte', value: '10' }],
  'candidate filtering drops the local event until historical bars are attached',
);

const persistedFilters = allTimeframeFilters;
assert.deepEqual(
  parseScannerSearchParams(new URLSearchParams({ filters: JSON.stringify(persistedFilters) }))
    .fieldFilters,
  persistedFilters,
);
const serializedPreset = serializeScannerPresetDefinition({
  id: 'macd-divergence-preset',
  name: 'MACD divergence now',
  filters: { ...DEFAULT_SCANNER_FILTERS, fieldFilters: persistedFilters },
  tableView: 'custom',
  createdAt: 1,
  updatedAt: 1,
});
assert.deepEqual(parseScannerPresetDefinition(serializedPreset), serializedPreset);

// --- Row matching --------------------------------------------------------------------------

const rowValues = Object.fromEntries(
  SCANNER_INDICATOR_TIMEFRAMES.map((timeframe, index) => [
    expectedColumns[timeframe],
    index % 2 === 0 ? 1 : -1,
  ]),
);
const row = scannerRow(rowValues);
for (const [index, timeframe] of SCANNER_INDICATOR_TIMEFRAMES.entries()) {
  assert.equal(
    matchesScannerFieldFilter(
      row,
      divergenceFilter({ timeframe, value: index % 2 === 0 ? 'buy' : 'sell' }),
    ),
    true,
    `${timeframe} matches its current signal`,
  );
  assert.equal(
    matchesScannerFieldFilter(
      row,
      divergenceFilter({ timeframe, value: index % 2 === 0 ? 'sell' : 'buy' }),
    ),
    false,
    `${timeframe} rejects the opposite signal`,
  );
}
assert.equal(
  matchesScannerFieldFilter(scannerRow({ M4D: 0 }), divergenceFilter()),
  false,
  'a neutral latest bar does not pass either signal direction',
);

console.log('scanner MACD four-bar divergence tests passed');
