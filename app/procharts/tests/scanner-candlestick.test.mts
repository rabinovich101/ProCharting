import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_CANDLESTICK_TIMEFRAMES,
  collectScannerCandlestickColumns,
  hasActiveScannerIndicatorFilters,
  isScannerFieldFilter,
  isScannerFieldFilterActive,
  matchesScannerFieldFilter,
  normalizeScannerFieldFilters,
  parseScannerSearchParams,
  parseScannerPresetDefinition,
  serializeScannerPresetDefinition,
  scannerFilterIdentity,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../../../packages/scanner-core/src/query.ts';
import {
  SCANNER_CANDLESTICK_PATTERNS,
  scannerCandlestickPatternColumn,
  scannerCandlestickReadyColumn,
} from '../../../packages/scanner-core/src/candlestick-patterns.ts';

const patternFilter = (overrides: Partial<ScannerFieldFilter> = {}): ScannerFieldFilter => ({
  field: 'candlestickPattern',
  operator: 'is',
  value: '',
  patterns: ['doji', 'hammerBullish'],
  timeframe: '1D',
  ...overrides,
});
const rowWith = (technicals: Record<string, number>): ScannerRow => ({
  id: 'STOCK:AAPL',
  symbol: 'AAPL',
  name: 'Apple',
  assetGroup: 'stocks',
  venue: 'stocks',
  market: 'NASDAQ',
  currency: 'USD',
  price: 100,
  change: 0,
  changePercent: 0,
  high: 102,
  low: 98,
  volume: 1000,
  quoteVolume: 100000,
  technicals,
});

test('all 44 patterns validate on all recorded timeframes and collect complete columns', () => {
  assert.equal(SCANNER_CANDLESTICK_PATTERNS.length, 44);
  const patterns = SCANNER_CANDLESTICK_PATTERNS.map(({ id }) => id);
  assert.equal(new Set(patterns).size, 44);
  for (const timeframe of SCANNER_CANDLESTICK_TIMEFRAMES) {
    const filter = patternFilter({ patterns, timeframe });
    assert.equal(isScannerFieldFilter(filter), true);
    assert.equal(hasActiveScannerIndicatorFilters([filter]), true);
    const columns = collectScannerCandlestickColumns([filter, filter]);
    assert.equal(columns.length, 45);
    assert.ok(columns.includes(scannerCandlestickReadyColumn(timeframe)));
    for (const pattern of patterns)
      assert.ok(columns.includes(scannerCandlestickPatternColumn(pattern, timeframe)));
  }
});

test('selected patterns use OR and read only the requested current-bar timeframe', () => {
  const filter = patternFilter();
  const doji = scannerCandlestickPatternColumn('doji');
  const hammer = scannerCandlestickPatternColumn('hammerBullish');
  assert.equal(matchesScannerFieldFilter(rowWith({ [doji]: 1, [hammer]: 0 }), filter), true);
  assert.equal(matchesScannerFieldFilter(rowWith({ [doji]: 0, [hammer]: 1 }), filter), true);
  assert.equal(matchesScannerFieldFilter(rowWith({ [doji]: 0, [hammer]: 0 }), filter), false);
  assert.equal(matchesScannerFieldFilter(rowWith({}), filter), false);
  assert.equal(matchesScannerFieldFilter(rowWith({ [doji]: -1 }), filter), false);
  assert.equal(
    matchesScannerFieldFilter(rowWith({ [doji]: 1 }), patternFilter({ timeframe: '1W' })),
    false,
  );
  assert.equal(
    matchesScannerFieldFilter(
      rowWith({ [scannerCandlestickPatternColumn('doji', '1W')]: 1 }),
      patternFilter({ timeframe: '1W' }),
    ),
    true,
  );
});

test('clearing the checklist disables the filter and requests no pattern work', () => {
  const filter = patternFilter({ patterns: [] });
  assert.equal(isScannerFieldFilter(filter), true);
  assert.equal(isScannerFieldFilterActive(filter), false);
  assert.equal(matchesScannerFieldFilter(rowWith({}), filter), true);
  assert.deepEqual(collectScannerCandlestickColumns([filter]), []);
});

test('pattern filters reject malformed selections and unrelated parameters', () => {
  for (const patch of [
    { patterns: 'doji' },
    { patterns: ['unknown'] },
    { patterns: ['doji', 'doji'] },
    { patterns: [null] },
    { patterns: Array(45).fill('doji') },
    { timeframe: '3M' },
    { timeframe: 60 },
    { operator: 'isNot' },
    { value: 'doji' },
    { length: '14' },
    { target: 'price' },
    { trendAge: '1' },
    { valueTo: '' },
    { allTimeframes: true },
    { indicatorId: 'id' },
  ])
    assert.equal(
      isScannerFieldFilter({ ...patternFilter(), ...patch }),
      false,
      JSON.stringify(patch),
    );
  assert.equal(
    isScannerFieldFilter({ field: 'price', operator: 'gt', value: '10', patterns: ['doji'] }),
    false,
  );
});

test('same timeframe updates one checklist; different timeframe conditions stay separate', () => {
  const daily = patternFilter();
  const weekly = patternFilter({ timeframe: '1W' });
  assert.equal(
    scannerFilterIdentity(daily),
    scannerFilterIdentity(patternFilter({ timeframe: undefined, patterns: ['doji'] })),
  );
  assert.notEqual(scannerFilterIdentity(daily), scannerFilterIdentity(weekly));
  assert.deepEqual(normalizeScannerFieldFilters([daily, daily, weekly]), [daily, weekly]);
});

test('URL and saved-preset round trips preserve all selections and timeframe', () => {
  const filter = patternFilter({
    patterns: SCANNER_CANDLESTICK_PATTERNS.map(({ id }) => id),
    timeframe: '120',
  });
  const filters = { ...DEFAULT_SCANNER_FILTERS, fieldFilters: [filter] };
  const query = parseScannerSearchParams(
    new URLSearchParams({ filters: JSON.stringify([filter]) }),
  );
  assert.deepEqual(query.fieldFilters, [filter]);
  const encoded = serializeScannerPresetDefinition({
    id: 'patterns',
    name: 'Patterns',
    createdAt: 1,
    updatedAt: 1,
    filters,
    tableView: 'custom',
  });
  const decoded = parseScannerPresetDefinition(encoded);
  assert.deepEqual(decoded?.filters.fieldFilters, [filter]);
});
