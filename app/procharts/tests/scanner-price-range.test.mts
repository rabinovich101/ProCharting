import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PRICE_RANGE_DEFAULT_OPERATOR,
  PRICE_RANGE_DEFAULT_PERIOD,
  priceRangeDraftError,
  priceRangeDraftFromFilter,
  priceRangeFilterFromDraft,
  priceRangeFilterSummary,
  type ScannerPriceRangeDraft,
} from '../features/scanner/lib/scanner-price-range-editor.ts';
import {
  DEFAULT_SCANNER_FILTERS,
  applyScannerQuery,
  collectScannerCustomExtremePeriods,
  createScannerSortValueResolver,
  hasScannerExtremeLevels,
  isScannerExtremeField,
  isScannerFieldFilter,
  isScannerFieldFilterActive,
  isScannerSort,
  matchesScannerFieldFilter,
  normalizeScannerFieldFilters,
  normalizeScannerSort,
  parseScannerPresetDefinition,
  parseScannerPriceRangeColumn,
  parseScannerSearchParams,
  resolveScannerPriceRange,
  scannerFieldFilterError,
  scannerFilterIdentity,
  scannerFilterOperatorsFor,
  scannerPriceRangeColumn,
  scannerPriceRangePeriods,
  serializeScannerPresetDefinition,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../../../packages/scanner-core/src/query.ts';

const makeRow = (symbol: string, technicals: Record<string, number>, price = 105): ScannerRow => ({
  id: `STOCK:${symbol}`,
  symbol,
  name: `${symbol} fixture`,
  assetGroup: 'stocks',
  venue: 'stocks',
  market: 'NASDAQ',
  currency: 'USD',
  price,
  asOf: Date.UTC(2026, 10, 13),
  open: price,
  high: price,
  low: price,
  change: 0,
  changePercent: 0,
  volume: 1_000,
  quoteVolume: price * 1_000,
  technicals,
});

const rangeFilter = (
  operator: ScannerFieldFilter['operator'],
  value: string,
  length = '30D',
  valueTo?: string,
): ScannerFieldFilter => ({
  field: 'priceRangePercent',
  operator,
  value,
  ...(valueTo === undefined ? {} : { valueTo }),
  length,
});

test('the reading is the band over its low, from both stored sides of the window', () => {
  const row = makeRow('BAND', { 'High.30D': 110, 'Low.30D': 100, 'High.1M': 121, 'Low.1M': 100 });
  assert.equal(resolveScannerPriceRange(row, '30D'), 10);
  assert.ok(Math.abs(resolveScannerPriceRange(row, '1M')! - 21) < 1e-9);
  // A flat window is a zero band, not a missing one.
  assert.equal(
    resolveScannerPriceRange(makeRow('FLAT', { 'High.30D': 50, 'Low.30D': 50 }), '30D'),
    0,
  );
});

test('a missing, unusable or inverted side gives no reading and no match', () => {
  const cases: Array<[string, Record<string, number>]> = [
    ['NOHIGH', { 'Low.30D': 100 }],
    ['NOLOW', { 'High.30D': 110 }],
    ['ZEROLOW', { 'High.30D': 110, 'Low.30D': 0 }],
    ['NEGLOW', { 'High.30D': 110, 'Low.30D': -1 }],
    ['INVERTED', { 'High.30D': 90, 'Low.30D': 100 }],
    ['NAN', { 'High.30D': Number.NaN, 'Low.30D': 100 }],
    ['OTHERWINDOW', { 'High.31D': 110, 'Low.31D': 100 }],
  ];
  const filter = rangeFilter('gte', '0');
  for (const [symbol, technicals] of cases) {
    const row = makeRow(symbol, technicals);
    assert.equal(resolveScannerPriceRange(row, '30D'), undefined, symbol);
    assert.equal(hasScannerExtremeLevels(row, filter), false, symbol);
    assert.equal(matchesScannerFieldFilter(row, filter), false, symbol);
  }
  const crypto: ScannerRow = {
    ...makeRow('BTCUSDT', {}),
    assetGroup: 'spot',
    technicals: undefined,
  };
  assert.equal(matchesScannerFieldFilter(crypto, filter), false);
});

test('every condition compares the band, endpoints included', () => {
  // 10% exactly, built from values whose division carries float noise.
  const row = makeRow('EDGE', { 'High.30D': 0.33, 'Low.30D': 0.3 });
  const expectations: Array<[ScannerFieldFilter, boolean]> = [
    [rangeFilter('lte', '10'), true],
    [rangeFilter('lt', '10'), false],
    [rangeFilter('eq', '10'), true],
    [rangeFilter('gte', '10'), true],
    [rangeFilter('gt', '10'), false],
    [rangeFilter('between', '5', '30D', '10'), true],
    [rangeFilter('between', '10', '30D', '15'), true],
    [rangeFilter('between', '10.01', '30D', '15'), false],
    [rangeFilter('lte', '9.99'), false],
  ];
  for (const [filter, expected] of expectations) {
    assert.equal(matchesScannerFieldFilter(row, filter), expected, JSON.stringify(filter));
  }
});

test('the window is read from length; a chip naming none reads 52 weeks', () => {
  const row = makeRow('WINDOWS', {
    'High.52W': 200,
    'Low.52W': 100,
    'High.30D': 104,
    'Low.30D': 100,
  });
  assert.equal(matchesScannerFieldFilter(row, rangeFilter('lte', '5')), true);
  const noWindow: ScannerFieldFilter = { field: 'priceRangePercent', operator: 'lte', value: '5' };
  assert.equal(matchesScannerFieldFilter(row, noWindow), false);
  assert.equal(matchesScannerFieldFilter(row, { ...noWindow, value: '100' }), true);
});

test('validation accepts calendar windows and numeric conditions only', () => {
  assert.deepEqual(scannerFilterOperatorsFor('priceRangePercent'), [
    'gt',
    'gte',
    'lt',
    'lte',
    'eq',
    'between',
  ]);
  const accepted: ScannerFieldFilter[] = [
    rangeFilter('lte', '10'),
    rangeFilter('lte', '0'),
    rangeFilter('gt', '250'),
    rangeFilter('between', '5', '3M', '15'),
    rangeFilter('lte', '10', 'All'),
    rangeFilter('lte', '10', '3650D'),
    rangeFilter('lte', '10', '10Y'),
    { field: 'priceRangePercent', operator: 'lte', value: '10' },
  ];
  for (const filter of accepted) {
    assert.equal(isScannerFieldFilter(filter), true, JSON.stringify(filter));
    assert.equal(isScannerFieldFilterActive(filter), true, JSON.stringify(filter));
    assert.equal(scannerFieldFilterError(filter, 'filters[0]'), null, JSON.stringify(filter));
  }
  const refused: unknown[] = [
    rangeFilter('lte', '-1'),
    rangeFilter('lte', ''),
    rangeFilter('lte', 'ten'),
    rangeFilter('between', '15', '30D', '5'),
    rangeFilter('between', '5', '30D'),
    rangeFilter('lte', '10', '0D'),
    rangeFilter('lte', '10', '3651D'),
    rangeFilter('lte', '10', '30'),
    rangeFilter('abovePercent', '10'),
    rangeFilter('outside', '5', '30D', '10'),
    rangeFilter('missing', ''),
    { ...rangeFilter('lte', '10'), timeframe: '1W' },
    { ...rangeFilter('lte', '10'), line: 'upper' },
    { ...rangeFilter('lte', '10'), length2: '5' },
    { ...rangeFilter('lte', '10'), target: 'price' },
  ];
  for (const filter of refused) {
    assert.equal(isScannerFieldFilter(filter), false, JSON.stringify(filter));
  }
  assert.throws(
    () =>
      parseScannerSearchParams(
        new URLSearchParams({ filters: JSON.stringify([rangeFilter('lte', '-1')]) }),
      ),
    /not a valid scanner query|filters/i,
  );
});

test('it is an extreme chip, so custom windows are loaded once and precomputed ones are not', () => {
  assert.equal(isScannerExtremeField('priceRangePercent'), true);
  assert.deepEqual(
    collectScannerCustomExtremePeriods([
      rangeFilter('lte', '10', '30D'),
      rangeFilter('lte', '20', '30D'),
      rangeFilter('lte', '10', '1M'),
      rangeFilter('lte', '10', '52W'),
      { field: 'percentOffHigh', operator: 'lte', value: '5', length: '6W' },
    ]),
    ['30D', '6W'],
  );
});

test('two windows are two chips; an identical chip is a duplicate', () => {
  const month = rangeFilter('lte', '10', '1M');
  const quarter = rangeFilter('lte', '20', '3M');
  assert.notEqual(scannerFilterIdentity(month), scannerFilterIdentity(quarter));
  assert.notEqual(
    scannerFilterIdentity(month),
    scannerFilterIdentity(rangeFilter('lte', '10', '30D')),
  );
  assert.deepEqual(normalizeScannerFieldFilters([month, quarter, { ...month, value: '10.0' }]), [
    month,
    quarter,
  ]);
  assert.deepEqual(scannerPriceRangePeriods([month, quarter, { ...month, value: '5' }]), [
    '1M',
    '3M',
  ]);
  assert.deepEqual(scannerPriceRangePeriods([rangeFilter('lte', '-1', '1M')]), []);
});

test('the column sort reconnects to an applied chip on its window and orders by the band', () => {
  const filters = [rangeFilter('lte', '50', '30D')];
  const sort = scannerPriceRangeColumn('30D');
  assert.equal(sort, 'priceRange|30D');
  assert.equal(parseScannerPriceRangeColumn(sort), '30D');
  assert.equal(parseScannerPriceRangeColumn('priceRange|30'), undefined);
  assert.equal(parseScannerPriceRangeColumn('change|1W'), undefined);
  assert.equal(isScannerSort(sort, filters), true);
  assert.equal(isScannerSort(sort, []), false);
  assert.equal(isScannerSort('priceRange|1M', filters), false);
  assert.equal(
    normalizeScannerSort({ ...DEFAULT_SCANNER_FILTERS, sort, fieldFilters: [] }).sort,
    'quoteVolume',
  );

  const rows = [
    makeRow('WIDE', { 'High.30D': 140, 'Low.30D': 100 }),
    makeRow('TIGHT', { 'High.30D': 103, 'Low.30D': 100 }),
    makeRow('MID', { 'High.30D': 112, 'Low.30D': 100 }),
    makeRow('NONE', {}),
  ];
  assert.equal(createScannerSortValueResolver(sort, filters)(rows[1]!), 3);
  assert.equal(createScannerSortValueResolver(sort, filters)(rows[3]!), undefined);
  const query = parseScannerSearchParams(
    new URLSearchParams({
      assets: 'stocks',
      filters: JSON.stringify([rangeFilter('lte', '50', '30D')]),
      sort,
      direction: 'asc',
    }),
  );
  assert.equal(query.sort, sort);
  const result = applyScannerQuery(rows, { ...query, offset: 0, limit: 10 });
  assert.deepEqual(
    result.rows.map(({ symbol }) => symbol),
    ['TIGHT', 'MID', 'WIDE'],
  );
  const descending = applyScannerQuery([...rows, makeRow('OPEN', {})], {
    ...query,
    fieldFilters: [rangeFilter('gte', '0', '30D')],
    direction: 'desc',
    offset: 0,
    limit: 10,
  });
  assert.deepEqual(
    descending.rows.map(({ symbol }) => symbol),
    ['WIDE', 'MID', 'TIGHT'],
  );
});

test('saved screens keep the chip and its window', () => {
  const filters = {
    ...DEFAULT_SCANNER_FILTERS,
    fieldFilters: [rangeFilter('between', '5', '3M', '15'), rangeFilter('lte', '10', '30D')],
    sort: scannerPriceRangeColumn('30D'),
  };
  const restored = parseScannerPresetDefinition(
    JSON.parse(JSON.stringify(serializeScannerPresetDefinition({ filters, tableView: 'custom' }))),
  );
  assert.ok(restored);
  assert.deepEqual(restored.filters.fieldFilters, filters.fieldFilters);
  assert.equal(restored.filters.sort, 'priceRange|30D');
});

test('the editor opens a chip on its own window and writes the window it shows', () => {
  assert.equal(PRICE_RANGE_DEFAULT_PERIOD, '1M');
  assert.equal(PRICE_RANGE_DEFAULT_OPERATOR, 'lte');
  assert.deepEqual(priceRangeDraftFromFilter(rangeFilter('lte', '10', '30D')), {
    periodCount: '30',
    periodUnit: 'D',
    operator: 'lte',
    value: '10',
    valueTo: '',
  });
  // A chip written without a window screens 52 weeks, so it reopens there.
  assert.deepEqual(
    priceRangeDraftFromFilter({ field: 'priceRangePercent', operator: 'lte', value: '10' }),
    { periodCount: '52', periodUnit: 'W', operator: 'lte', value: '10', valueTo: '' },
  );
  assert.equal(priceRangeDraftFromFilter(rangeFilter('lte', '10', 'All')).periodUnit, 'All');

  const draft: ScannerPriceRangeDraft = {
    periodCount: ' 6 ',
    periodUnit: 'W',
    operator: 'between',
    value: ' 5',
    valueTo: '15 ',
  };
  assert.deepEqual(priceRangeFilterFromDraft(draft), {
    field: 'priceRangePercent',
    operator: 'between',
    value: '5',
    valueTo: '15',
    length: '6W',
  });
  assert.equal(priceRangeDraftError(draft), '');
  assert.deepEqual(priceRangeFilterFromDraft({ ...draft, periodUnit: 'All', operator: 'lte' }), {
    field: 'priceRangePercent',
    operator: 'lte',
    value: '5',
    length: 'All',
  });
});

test('the editor refuses what the scanner would refuse, and says why', () => {
  const draft: ScannerPriceRangeDraft = {
    periodCount: '30',
    periodUnit: 'D',
    operator: 'lte',
    value: '10',
    valueTo: '',
  };
  const refused: Array<[Partial<ScannerPriceRangeDraft>, string]> = [
    [{ periodCount: '0' }, 'Enter a whole period from 1 to 3650 days.'],
    [{ periodCount: '121', periodUnit: 'M' }, 'Enter a whole period from 1 to 120 months.'],
    [{ periodCount: '1.5' }, 'Enter a whole period from 1 to 3650 days.'],
    [{ value: '' }, 'Enter a nonnegative percentage.'],
    [{ value: '-2' }, 'Enter a nonnegative percentage.'],
    [{ value: 'x' }, 'Enter a nonnegative percentage.'],
    [
      { operator: 'between', value: '15', valueTo: '5' },
      'Enter nonnegative percentages, with the lower bound first.',
    ],
    [
      { operator: 'between', value: '5', valueTo: '' },
      'Enter nonnegative percentages, with the lower bound first.',
    ],
  ];
  for (const [patch, message] of refused) {
    const candidate = { ...draft, ...patch };
    assert.equal(priceRangeFilterFromDraft(candidate), null, JSON.stringify(patch));
    assert.equal(priceRangeDraftError(candidate), message, JSON.stringify(patch));
  }
});

test('chips read the window, the condition and the band', () => {
  assert.equal(
    priceRangeFilterSummary(rangeFilter('lte', '10', '30D')),
    'Price range · 30 days · ≤10%',
  );
  assert.equal(
    priceRangeFilterSummary(rangeFilter('between', '5', '3M', '15')),
    'Price range · 3 months · 5–15%',
  );
  assert.equal(
    priceRangeFilterSummary(rangeFilter('gt', '20', '1W')),
    'Price range · 1 week · >20%',
  );
  assert.equal(
    priceRangeFilterSummary({ field: 'priceRangePercent', operator: 'lte', value: '10' }),
    'Price range · 52 weeks · ≤10%',
  );
});
