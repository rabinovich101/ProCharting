import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  getScannerTableValueTone,
  migrateScannerFilters,
} from '../features/scanner/lib/scanner-client';
import { contextualFilterPresetSet, TABLE_COLUMNS } from '../features/scanner/lib/scanner-config';
import {
  applyScannerQuery,
  parseScannerSearchParams,
  type ScannerFieldFilter,
  type ScannerFilterState,
  type ScannerRow,
} from '../lib/scanner';
import {
  formatScannerTableCell,
  formatScannerTableValue,
  type ScannerTableColumn,
} from '../lib/scannerTable';

const stock = (values: Partial<ScannerRow>): ScannerRow =>
  ({
    symbol: 'SKYD',
    name: 'Skydance Corporation',
    assetGroup: 'stocks',
    market: 'NASDAQ',
    currency: 'USD',
    price: 6.92,
    ...values,
  }) as ScannerRow;

const customColumn = (key: string): ScannerTableColumn => {
  const column = TABLE_COLUMNS.custom.find((candidate) => candidate.key === key);
  assert.ok(column, `custom view has no ${key} column`);
  return column;
};

const ratingColumn = customColumn('analystRating');

// TradingView's labels for its 1 to 3 recommendation mark, each lower bound inclusive.
const RATING_BOUNDARIES: ReadonlyArray<[number, string, 'positive' | 'flat' | 'negative']> = [
  [1, 'Strong buy', 'positive'],
  [1.2499, 'Strong buy', 'positive'],
  [1.25, 'Buy', 'positive'],
  [1.7499, 'Buy', 'positive'],
  [1.75, 'Neutral', 'flat'],
  [2.2499, 'Neutral', 'flat'],
  [2.25, 'Sell', 'negative'],
  [2.7499, 'Sell', 'negative'],
  [2.75, 'Strong sell', 'negative'],
  [3, 'Strong sell', 'negative'],
];

test('analyst rating label and tone follow TradingView at every band boundary', () => {
  for (const [mark, label, tone] of RATING_BOUNDARIES) {
    const row = stock({ analystRating: mark });
    assert.equal(formatScannerTableValue(row, ratingColumn), label, `label at ${mark}`);
    assert.equal(getScannerTableValueTone(row, ratingColumn), tone, `tone at ${mark}`);
  }
  // The owner's two rows that read "Buy" on the old 1 to 5 cuts.
  assert.equal(
    formatScannerTableValue(stock({ analystRating: 1.961538 }), ratingColumn),
    'Neutral',
  );
  assert.equal(
    formatScannerTableValue(stock({ analystRating: 1.928571 }), ratingColumn),
    'Neutral',
  );
});

test('a stock without a mark reads "No rating"; other asset groups keep the dash', () => {
  const uncovered = stock({ analystRating: undefined });
  assert.equal(formatScannerTableValue(uncovered, ratingColumn), 'No rating');
  assert.equal(getScannerTableValueTone(uncovered, ratingColumn), undefined);
  const coin = stock({ assetGroup: 'crypto', symbol: 'BTCUSDT', analystRating: undefined });
  assert.equal(formatScannerTableValue(coin, ratingColumn), '—');
});

test('analyst rating presets tile the 1 to 3 scale with the label of the same name', () => {
  const presets = contextualFilterPresetSet('analystRating')?.presets ?? [];
  const bands = presets.filter((preset) => preset.filter.operator !== 'missing');
  assert.deepEqual(
    bands.map((preset) => preset.title),
    ['Strong buy', 'Buy', 'Neutral', 'Sell', 'Strong sell'],
  );
  const nextDouble = (value: number) => {
    const bits = new Float64Array([value]);
    new BigInt64Array(bits.buffer)[0]! += 1n;
    return bits[0]!;
  };
  for (let index = 0; index < bands.length; index += 1) {
    const { operator, value, valueTo } = bands[index]!.filter;
    for (const bound of [value, valueTo]) {
      if (bound !== undefined) assert.equal(String(Number(bound)), bound, `${bound} round-trips`);
    }
    const upper = operator === 'between' ? valueTo : operator === 'lte' ? value : undefined;
    const lower = operator === 'between' || operator === 'gte' ? value : undefined;
    if (upper !== undefined && index + 1 < bands.length) {
      assert.equal(nextDouble(Number(upper)), Number(bands[index + 1]!.filter.value));
    }
    // Both ends of a band carry the band's own label.
    for (const mark of [lower, upper]) {
      if (mark === undefined) continue;
      const row = stock({ analystRating: Number(mark) });
      assert.equal(formatScannerTableValue(row, ratingColumn), bands[index]!.title);
    }
  }
  assert.equal(presets.at(-1)?.title, 'No rating');
  assert.equal(presets.at(-1)?.filter.operator, 'missing');

  // Every mark matches exactly one band through the real evaluator.
  const rows = RATING_BOUNDARIES.map(([mark]) =>
    stock({ symbol: String(mark), analystRating: mark }),
  );
  const matches = new Map<string, string[]>();
  for (const band of bands) {
    const query = parseScannerSearchParams(
      new URLSearchParams({
        assets: 'stocks',
        filters: JSON.stringify([{ field: 'analystRating', ...band.filter }]),
      }),
    );
    for (const row of applyScannerQuery(rows, query).rows) {
      matches.set(row.symbol, [...(matches.get(row.symbol) ?? []), band.title]);
    }
  }
  for (const [mark, label] of RATING_BOUNDARIES) {
    assert.deepEqual(matches.get(String(mark)), [label], `mark ${mark}`);
  }
});

const savedScreen = (fieldFilters: ScannerFieldFilter[]): ScannerFilterState =>
  ({
    assetGroups: ['stocks'],
    indexIds: [],
    query: '',
    fieldFilters,
  }) as unknown as ScannerFilterState;

test('a saved screen holding an old analyst preset moves to the band of the same name', () => {
  const legacy: Array<[ScannerFieldFilter, string]> = [
    [{ field: 'analystRating', operator: 'lte', value: '1.5' }, 'strong-buy'],
    [
      { field: 'analystRating', operator: 'between', value: '1.5000000000000002', valueTo: '2.5' },
      'buy',
    ],
    [
      {
        field: 'analystRating',
        operator: 'between',
        value: '2.5000000000000004',
        valueTo: '3.4999999999999996',
      },
      'neutral',
    ],
    [
      { field: 'analystRating', operator: 'between', value: '3.5', valueTo: '4.499999999999999' },
      'sell',
    ],
    [{ field: 'analystRating', operator: 'gte', value: '4.5' }, 'strong-sell'],
  ];
  const presets = contextualFilterPresetSet('analystRating')?.presets ?? [];
  for (const [filter, id] of legacy) {
    const band = presets.find((preset) => preset.id === id)!;
    const migrated = migrateScannerFilters(savedScreen([filter])).fieldFilters[0];
    assert.deepEqual(migrated, { field: 'analystRating', ...band.filter }, id);
    // Running it again changes nothing.
    assert.deepEqual(migrateScannerFilters(savedScreen([migrated!])).fieldFilters[0], migrated);
  }

  const handTyped: ScannerFieldFilter[] = [
    { field: 'analystRating', operator: 'lte', value: '2' },
    { field: 'analystRating', operator: 'between', value: '1.5', valueTo: '2.5' },
    { field: 'analystRating', operator: 'gte', value: '4' },
    { field: 'analystRating', operator: 'missing', value: '' },
    { field: 'price', operator: 'lte', value: '1.5' },
  ];
  for (const filter of handTyped) {
    assert.deepEqual(migrateScannerFilters(savedScreen([filter])).fieldFilters[0], filter);
  }
});

test('a stock price prints two decimals from 1 up and four below, with grouping', () => {
  const price = customColumn('price');
  const cases: Array<[number, string]> = [
    [251, '251.00 USD'],
    [40.52, '40.52 USD'],
    [4.4992, '4.50 USD'],
    [125.4, '125.40 USD'],
    [1261.58, '1,261.58 USD'],
    [1, '1.00 USD'],
    [0.5, '0.5000 USD'],
    [0.01234, '0.0123 USD'],
  ];
  for (const [value, text] of cases) {
    assert.equal(formatScannerTableValue(stock({ price: value }), price), text);
  }
  // Other asset groups keep their trimmed precision.
  const coin = stock({ assetGroup: 'crypto', currency: 'USDT', price: 4.4992 });
  assert.equal(formatScannerTableValue(coin, price), '4.4992 USDT');
  assert.equal(formatScannerTableValue({ ...coin, price: 251 }, price), '251 USDT');
});

test('EPS and dividend per share print two decimals with their currency', () => {
  const eps = customColumn('epsDiluted');
  const dividend = TABLE_COLUMNS.dividends.find((column) => column.key === 'dividendPerShare')!;
  const incomeEps = TABLE_COLUMNS.incomeStatement.find((column) => column.key === 'epsDiluted')!;
  assert.equal(formatScannerTableValue(stock({ epsDiluted: -0.2654 }), eps), '\u22120.27 USD');
  assert.equal(formatScannerTableValue(stock({ epsDiluted: 31.5588 }), eps), '31.56 USD');
  assert.equal(formatScannerTableValue(stock({ epsDiluted: -0.001 }), eps), '0.00 USD');
  assert.equal(formatScannerTableValue(stock({ epsDiluted: 1234.5 }), incomeEps), '1,234.50 USD');
  assert.equal(formatScannerTableValue(stock({ dividendPerShare: 0 }), dividend), '0.00 USD');
  assert.equal(formatScannerTableValue(stock({ dividendPerShare: 0.27 }), dividend), '0.27 USD');
});

test('the table prints a sector in sentence case; the shared value keeps the stored text', () => {
  const sector = customColumn('sector');
  const providerSectors: Array<[string, string]> = [
    ['Consumer Services', 'Consumer services'],
    ['Non-Energy Minerals', 'Non-energy minerals'],
    ['Consumer Non-Durables', 'Consumer non-durables'],
    ['Finance', 'Finance'],
  ];
  for (const [stored, shown] of providerSectors) {
    const row = stock({ sector: stored });
    assert.equal(formatScannerTableCell(row, sector), shown);
    assert.equal(formatScannerTableValue(row, sector), stored);
  }
  assert.equal(formatScannerTableCell(stock({ sector: undefined }), sector), '—');
});

test('every numeric format prints a negative figure with U+2212', () => {
  const negative = stock({
    price: -1.5,
    change: -0.36,
    changePercent: -2.08,
    epsDiluted: -5.4058,
    volumeChangePercent: -12.4,
    netIncome: -1_250_000_000,
    peRatio: -3.456,
    quoteVolume: -2_500,
  });
  const cases: Array<[ScannerTableColumn, string]> = [
    [{ key: 'price', label: 'Price', format: 'price' }, '\u22121.50 USD'],
    [{ key: 'change', label: 'Change', format: 'change' }, '\u22120.36 USD'],
    [{ key: 'changePercent', label: 'Chg %', format: 'percent' }, '\u22122.08%'],
    [{ key: 'epsDiluted', label: 'EPS', format: 'perShare' }, '\u22125.41 USD'],
    [{ key: 'netIncome', label: 'Net income', format: 'compactCurrency' }, '\u22121.25B USD'],
    [{ key: 'quoteVolume', label: 'Vol', format: 'compact' }, '\u22122.5K'],
    [{ key: 'peRatio', label: 'P/E', format: 'ratio' }, '\u22123.46'],
  ];
  for (const [column, text] of cases) {
    assert.equal(formatScannerTableValue(negative, column), text, column.format);
  }
  // Positive figures and text are untouched.
  assert.equal(formatScannerTableValue(stock({ changePercent: 2.08 }), cases[2]![0]), '+2.08%');
  assert.equal(formatScannerTableValue(stock({ sector: '-Odd' }), customColumn('sector')), '-Odd');
});
