import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_ALGO_VERSION,
  applyScannerQuery,
  isScannerFieldFilter,
  isScannerFieldFilterActive,
  matchesScannerFieldFilter,
  type ScannerFieldFilter,
} from '../../../packages/scanner-core/src/index.ts';
import { loadScannerBaseRows, loadScannerTechnicals } from '../src/rows.ts';

const rawRow = (symbol: string, version = SCANNER_ALGO_VERSION, price = 19) => ({
  symbol,
  algo_version: version,
  as_of: 1_700_000_000_000,
  close: price,
  high: price + 1,
  low: price - 1,
  volume: 1_000,
  quote_volume: price * 1_000,
  updated_at: '2026-09-05T00:00:00.000Z',
  metric_values: { 'High.52W': 100, 'Low.52W': 10, 'High.All': 200, SMA50: 20 },
});

const loadRows = async (input: ReturnType<typeof rawRow>[]) => {
  const calls: Array<{ sql: string; parameters: unknown[] }> = [];
  const db = {
    query: async (sql: string, parameters: unknown[] = []) => {
      calls.push({ sql, parameters });
      const versions = parameters[2] as readonly string[];
      return { rows: input.filter((row) => versions.includes(row.algo_version)), rowCount: 0 };
    },
  };
  return { ...(await loadScannerBaseRows(db, 'stocks', SCANNER_ALGO_VERSION)), calls };
};

test('compatible snapshots preserve the universe but only refreshed rows expose price extremes', async () => {
  const { rows, calls } = await loadRows([
    rawRow('CURRENT'),
    rawRow('PREVIOUS', 'scanner-v4'),
    rawRow('ORIGINAL', 'scanner-v3'),
    rawRow('INCOMPATIBLE', 'scanner-v2'),
  ]);
  assert.deepEqual(
    rows.map((row) => row.symbol),
    ['CURRENT', 'PREVIOUS', 'ORIGINAL'],
  );
  assert.ok(calls[0].sql.includes('metrics.algo_version = any($3::text[])'));
  assert.equal(calls[0].parameters[1], '1d');
  assert.equal(rows[0].technicals?.['High.52W'], 100);
  assert.equal(rows[0].technicals?.['High.All'], 200);
  for (const old of rows.slice(1)) {
    assert.equal(old.technicals?.SMA50, 20);
    assert.equal(old.technicals?.['High.52W'], undefined);
    assert.equal(old.technicals?.['High.All'], undefined);
  }
});

test('dynamic indicators keep compatible snapshot versions during the price-extreme refresh', async () => {
  const versions = ['scanner-v2', 'scanner-v3', 'scanner-v4', SCANNER_ALGO_VERSION];
  const db = {
    query: async (sql: string, parameters: unknown[] = []) => {
      assert.ok(sql.includes('algo_version = any($3::text[])'));
      assert.equal(parameters[1], '1h');
      const allowed = parameters[2] as readonly string[];
      return {
        rows: versions
          .filter((version) => allowed.includes(version))
          .map((symbol) => ({ symbol, c0: '55' })),
        rowCount: 0,
      };
    },
  };
  const result = await loadScannerTechnicals(db, 'stocks', ['RSI|60'], SCANNER_ALGO_VERSION, [
    '1h',
  ]);
  assert.deepEqual(Object.keys(result.bySymbol), [
    'scanner-v3',
    'scanner-v4',
    SCANNER_ALGO_VERSION,
  ]);
});

test('52-week distance scans evaluate the whole loaded universe before pagination', async () => {
  const { rows } = await loadRows(
    Array.from({ length: 2_501 }, (_, index) =>
      rawRow(`STOCK${index}`, SCANNER_ALGO_VERSION, index === 2_500 ? 19 : 90),
    ),
  );
  const result = applyScannerQuery(rows, {
    ...DEFAULT_SCANNER_FILTERS,
    assetGroups: ['stocks'],
    fieldFilters: [{ field: 'percentOffHigh', operator: 'gte', value: '81', length: '52W' }],
    offset: 0,
    limit: 50,
  });
  assert.equal(result.total, 1);
  assert.equal(result.rows[0].symbol, 'STOCK2500');
});

test('custom percentage boundaries survive decimal price arithmetic', async () => {
  const {
    rows: [row],
  } = await loadRows([rawRow('DECIMAL', SCANNER_ALGO_VERSION, 34.98)]);
  row.technicals = { 'Low.52W': 33 };
  const filter: ScannerFieldFilter = {
    field: 'percentAboveLow',
    operator: 'eq',
    value: '6',
    length: '52W',
  };
  assert.equal(matchesScannerFieldFilter(row, filter), true);
  assert.equal(matchesScannerFieldFilter(row, { ...filter, operator: 'gte' }), true);
  assert.equal(matchesScannerFieldFilter(row, { ...filter, operator: 'lte' }), true);
  assert.equal(matchesScannerFieldFilter(row, { ...filter, operator: 'lt' }), false);
  assert.equal(
    matchesScannerFieldFilter(row, { ...filter, operator: 'between', valueTo: '6' }),
    true,
  );
  assert.equal(matchesScannerFieldFilter({ ...row, price: 35 }, filter), false);
});

test('custom percentages reject invalid bounds before a filter can be applied or accepted', () => {
  const valid: ScannerFieldFilter = {
    field: 'percentOffHigh',
    operator: 'gte',
    value: '81',
    length: '52W',
  };
  for (const invalid of [
    { value: '' },
    { value: '-1' },
    { value: '101' },
    { value: 'Infinity' },
    { value: 'NaN' },
    { length: '2Y' },
    { operator: 'between', value: '5' },
    { operator: 'between', value: '5', valueTo: '3' },
    { operator: 'between', value: '5', valueTo: '101' },
    { operator: 'is' },
    { operator: 'missing' },
  ]) {
    const filter = { ...valid, ...invalid } as ScannerFieldFilter;
    assert.equal(isScannerFieldFilterActive(filter), false, JSON.stringify(filter));
    assert.equal(isScannerFieldFilter(filter), false, JSON.stringify(filter));
  }
  for (const filter of [
    valid,
    { ...valid, value: '0' },
    { ...valid, value: '100' },
    { ...valid, valueTo: '' },
    { ...valid, operator: 'between', value: '1.5', valueTo: '3' },
    { ...valid, field: 'percentAboveLow', value: '300' },
  ] as ScannerFieldFilter[]) {
    assert.equal(isScannerFieldFilterActive(filter), true, JSON.stringify(filter));
    assert.equal(isScannerFieldFilter(filter), true, JSON.stringify(filter));
  }
});
