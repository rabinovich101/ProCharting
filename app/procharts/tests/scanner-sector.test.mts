import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_SCANNER_FILTERS,
  filterScannerRows,
  isScannerFieldFilter,
  isScannerFieldFilterActive,
  isScannerFilterState,
  matchesScannerFieldFilter,
  normalizeScannerFieldFilters,
  parseScannerPresetDefinition,
  parseScannerSearchParams,
  scannerFilterIdentity,
  serializeScannerPresetDefinition,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../../../packages/scanner-core/src/query.ts';

const sectorFilter = (overrides: Partial<ScannerFieldFilter> = {}): ScannerFieldFilter => ({
  field: 'sector',
  operator: 'is',
  value: '',
  values: ['Technology services', 'Finance'],
  ...overrides,
});
// Rows carry the provider's title case; the checklist sends the picker's sentence case.
const rowIn = (symbol: string, sector: string | undefined): ScannerRow => ({
  id: `STOCK:${symbol}`,
  symbol,
  name: symbol,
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
  ...(sector === undefined ? {} : { sector }),
});
const ROWS = [
  rowIn('AAPL', 'Technology Services'),
  rowIn('JPM', 'Finance'),
  rowIn('NVDA', 'Electronic Technology'),
  rowIn('BTC', undefined),
];
const symbolsMatching = (filter: ScannerFieldFilter): string[] =>
  filterScannerRows(ROWS, { ...DEFAULT_SCANNER_FILTERS, fieldFilters: [filter] }).map(
    (row) => row.symbol,
  );

test('ticked sectors match any of them, ignoring case, and never a row without a sector', () => {
  const filter = sectorFilter();
  assert.equal(isScannerFieldFilter(filter), true);
  assert.equal(isScannerFieldFilterActive(filter), true);
  assert.deepEqual(symbolsMatching(filter).sort(), ['AAPL', 'JPM']);
  assert.deepEqual(symbolsMatching(sectorFilter({ values: ['ELECTRONIC TECHNOLOGY'] })), ['NVDA']);
  assert.equal(matchesScannerFieldFilter(rowIn('BTC', undefined), filter), false);
});

test('each filter object answers from its own list', () => {
  // The lowercased list is memoized per filter; a second list must not read the first one's.
  const finance = sectorFilter({ values: ['Finance'] });
  const technology = sectorFilter({ values: ['Technology services'] });
  assert.equal(matchesScannerFieldFilter(rowIn('JPM', 'Finance'), finance), true);
  assert.equal(matchesScannerFieldFilter(rowIn('JPM', 'Finance'), technology), false);
  assert.equal(matchesScannerFieldFilter(rowIn('AAPL', 'Technology Services'), technology), true);
});

test('an empty list is valid and inactive, so it screens nothing out', () => {
  const filter = sectorFilter({ values: [] });
  assert.equal(isScannerFieldFilter(filter), true);
  assert.equal(isScannerFieldFilterActive(filter), false);
  assert.deepEqual(symbolsMatching(filter), ['AAPL', 'JPM', 'NVDA', 'BTC']);
});

test('a chip saved from the one-tap list still validates and matches its one sector', () => {
  const legacy: ScannerFieldFilter = { field: 'sector', operator: 'is', value: 'Technology services' };
  assert.equal(isScannerFieldFilter(legacy), true);
  assert.deepEqual(symbolsMatching(legacy), ['AAPL']);
  assert.deepEqual(
    symbolsMatching({ field: 'sector', operator: 'contains', value: 'technology' }).sort(),
    ['AAPL', 'NVDA'],
  );
  // Both shapes are the one Sector chip, so the checklist replaces a saved single-value chip.
  assert.equal(scannerFilterIdentity(legacy), scannerFilterIdentity(sectorFilter()));
});

test('sector lists reject malformed selections and every other shape', () => {
  for (const patch of [
    { values: 'Finance' },
    { values: [null] },
    { values: [''] },
    { values: ['   '] },
    { values: ['Finance', 'finance'] },
    { values: ['Finance', ' Finance '] },
    { values: ['x'.repeat(81)] },
    { values: Array.from({ length: 129 }, (_, index) => `Sector ${index}`) },
    { operator: 'isNot' },
    { operator: 'contains' },
    { value: 'Finance' },
    { valueTo: '' },
    { timeframe: '1D' },
    { length: '14' },
    { target: 'price' },
    { patterns: ['doji'] },
  ])
    assert.equal(
      isScannerFieldFilter({ ...sectorFilter(), ...patch }),
      false,
      JSON.stringify(patch),
    );
  for (const field of ['industry', 'market', 'price', 'candlestickPattern'])
    assert.equal(isScannerFieldFilter({ ...sectorFilter(), field }), false, field);
  // A provider name the picker does not list is still a valid entry: the list is not closed.
  assert.equal(isScannerFieldFilter(sectorFilter({ values: ['Real Estate'] })), true);
  assert.equal(
    isScannerFieldFilter(sectorFilter({ values: Array.from({ length: 128 }, (_, i) => `S${i}`) })),
    true,
  );
});

test('URL and saved-preset round trips keep the list exactly as ticked', () => {
  const filter = sectorFilter({ values: ['Utilities', 'Commercial services', 'Finance'] });
  assert.deepEqual(normalizeScannerFieldFilters([filter]), [filter]);
  const query = parseScannerSearchParams(
    new URLSearchParams({ filters: JSON.stringify([filter]) }),
  );
  assert.deepEqual(query.fieldFilters, [filter]);
  const filters = { ...DEFAULT_SCANNER_FILTERS, fieldFilters: [filter] };
  assert.equal(isScannerFilterState(filters), true);
  const encoded = serializeScannerPresetDefinition({
    id: 'sectors',
    name: 'Sectors',
    createdAt: 1,
    updatedAt: 1,
    filters,
    tableView: 'custom',
  });
  assert.deepEqual(parseScannerPresetDefinition(encoded)?.filters.fieldFilters, [filter]);
});
