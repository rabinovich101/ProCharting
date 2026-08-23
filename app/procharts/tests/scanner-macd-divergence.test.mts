// MACD four-bar divergence scanner parity and current-bar filter semantics.
//
// Run: npx -y tsx tests/scanner-macd-divergence.test.mts

import assert from 'node:assert/strict';

import type { Candle } from '../lib/indicators';
import {
  DEFAULT_SCANNER_FILTERS,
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
  type ScannerRow,
} from '../lib/scanner';
import {
  SCANNER_MACD_DIVERGENCE_HISTORY_BARS,
  latestMacdFourBarDivergenceValue,
  requiredMacdDivergenceBars,
  scannerMacdDivergenceValues,
} from '../lib/scannerMacdDivergence';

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
  requiredMacdDivergenceBars([{ timeframe: '1D' }]),
  SCANNER_MACD_DIVERGENCE_HISTORY_BARS,
);
assert.deepEqual(
  scannerMacdDivergenceValues(makeCandles(Array(20).fill(100)), { timeframe: '1D' }),
  {},
);
assert.deepEqual(
  scannerMacdDivergenceValues(makeCandles(Array(60).fill(100)), { timeframe: '1D' }),
  { M4D: 0 },
  'a resolved series without a latest-bar event carries an explicit neutral value',
);
assert.equal(scannerMacdDivergenceColumn('1D'), 'M4D');
assert.equal(scannerMacdDivergenceColumn('1W'), 'M4D|1W');

// --- Validation, identity, normalization, and persistence ---------------------------------

for (const filter of [
  divergenceFilter(),
  divergenceFilter({ value: 'sell', timeframe: '1W' }),
  divergenceFilter({ timeframe: undefined }),
]) {
  assert.equal(isScannerFieldFilter(filter), true, `${JSON.stringify(filter)} is valid`);
  assert.equal(isScannerFieldFilterActive(filter), true, `${JSON.stringify(filter)} is active`);
}

for (const filter of [
  divergenceFilter({ operator: 'eq' }),
  divergenceFilter({ value: 'bullish' }),
  divergenceFilter({ timeframe: '60' }),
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
assert.equal(
  scannerFilterIdentity(divergenceFilter({ timeframe: '1W' })),
  'macdFourBarDivergence:1W',
);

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
  normalizeScannerFieldFilters([divergenceFilter({ timeframe: '60' })]),
  [],
  'unsupported intraday requests are removed during normalization',
);
assert.deepEqual(collectScannerMacdDivergenceRequests(normalized), [
  { timeframe: '1D' },
  { timeframe: '1W' },
]);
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

const persistedFilters = [
  divergenceFilter({ value: 'sell', timeframe: '1W' }),
  divergenceFilter({ timeframe: '1M' }),
];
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

const row = scannerRow({ M4D: 1, 'M4D|1W': -1 });
assert.equal(matchesScannerFieldFilter(row, divergenceFilter()), true);
assert.equal(matchesScannerFieldFilter(row, divergenceFilter({ value: 'sell' })), false);
assert.equal(
  matchesScannerFieldFilter(row, divergenceFilter({ value: 'sell', timeframe: '1W' })),
  true,
);
assert.equal(
  matchesScannerFieldFilter(scannerRow({ M4D: 0 }), divergenceFilter()),
  false,
  'a neutral latest bar does not pass either signal direction',
);

console.log('scanner MACD four-bar divergence tests passed');
