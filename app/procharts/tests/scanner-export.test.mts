import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import {
  DEFAULT_SCANNER_FILTERS,
  scannerFilterIdentity,
  scannerSupertrendAgeColumn,
  scannerSupertrendDirectionColumn,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../lib/scanner';
import {
  createScannerCsv,
  createScannerPdf,
  scannerExportFilename,
} from '../lib/scannerReport.server';
import {
  createScannerExportAbortContext,
  SCANNER_EXPORT_ADMISSION_LEASE_MS,
  SCANNER_EXPORT_OPERATION_TIMEOUT_MS,
} from '../lib/scanner-export-operation';
import {
  formatScannerTableValue,
  parseScannerExportColumns,
  SCANNER_PDF_MAX_COLUMNS,
  scannerExportRowLimit,
  serializeScannerExportColumns,
  type ScannerTableColumn,
} from '../lib/scannerTable';
import { TABLE_COLUMNS } from '../features/scanner/lib/scanner-config';

const row: ScannerRow = {
  id: 'STOCK:TEST',
  symbol: 'TEST',
  name: ' \t=München 日本',
  assetGroup: 'stocks',
  venue: 'stocks',
  market: 'NASDAQ',
  currency: 'USD',
  price: 210,
  change: 2.5,
  changePercent: 1.2,
  high: 212,
  low: 205,
  volume: 50_000_000,
  quoteVolume: 10_500_000_000,
  technicals: {
    'SRR@15:15': 212.1,
    SRVZR: 214.2,
    'SRVZR.score': 4,
    'SRVZR.tiers': 3,
    SRVR: 214.2,
    'SRVR.score': 4,
    'SRVR@M': 231,
    'SRVR.score@M': 8,
  },
};

const visibleColumns: ScannerTableColumn[] = [
  { key: 'symbol', label: 'Symbol', format: 'text' },
  { key: 'price', label: 'Price', format: 'price' },
  { key: 'changePercent', label: 'Change', sublabel: '1D', format: 'percent' },
];

test('serializes visible columns and keeps provider text inert in CSV', async () => {
  const columns = parseScannerExportColumns(serializeScannerExportColumns(visibleColumns), []);
  assert.ok(columns);
  assert.deepEqual(
    columns.map((column) => column.key),
    ['symbol', 'name', 'price', 'changePercent'],
  );

  const csv = await createScannerCsv({
    rows: [row],
    columns,
    title: 'All markets',
    viewLabel: 'Custom',
    generatedAt: new Date('2026-08-12T10:20:30.000Z'),
  });
  assert.ok(csv.startsWith('\uFEFF"Symbol","Name","Price","Change (1D)"\r\n'));
  assert.match(csv, /"TEST","' \t=München 日本","210.00 USD","\+1\.20%"/);
});

test('uses the server-owned format for provider text columns', () => {
  const columns = parseScannerExportColumns([{ key: 'name', label: 'Name', format: 'ratio' }], []);
  assert.ok(columns);
  assert.equal(columns[0]?.format, 'text');
});

test('hardens provider currency appended to a numeric display', async () => {
  const csv = await createScannerCsv({
    rows: [{ ...row, change: 1, currency: '+WEBSERVICE("https://evil.invalid")' }],
    columns: [{ key: 'change', label: 'Change', format: 'change' }],
    title: 'All markets',
    viewLabel: 'Custom',
    generatedAt: new Date('2026-08-12T10:20:30.000Z'),
  });
  assert.match(csv, /"'\+1 \+WEBSERVICE\(""https:\/\/evil\.invalid""\)"/);
});

test('CSV prints a negative figure with a hyphen-minus so a spreadsheet reads a number', async () => {
  const columns: ScannerTableColumn[] = [
    { key: 'changePercent', label: 'Chg %', format: 'percent' },
    { key: 'change', label: 'Change', format: 'change' },
    { key: 'epsDiluted', label: 'EPS', format: 'perShare' },
  ];
  const negative = { ...row, changePercent: -2.08, change: -0.36, epsDiluted: -5.4058 };
  // The table prints U+2212 ...
  assert.deepEqual(
    columns.map((column) => formatScannerTableValue(negative, column)),
    ['\u22122.08%', '\u22120.36 USD', '\u22125.41 USD'],
  );
  const csv = await createScannerCsv({
    rows: [negative],
    columns,
    title: 'All markets',
    viewLabel: 'Custom',
    generatedAt: new Date('2026-08-12T10:20:30.000Z'),
  });
  // ... and the CSV a hyphen-minus, unescaped because the guard still reads it as a number.
  assert.ok(csv.includes('"-2.08%","-0.36 USD","-5.41 USD"'), csv);
  assert.ok(!csv.includes('\u2212'));
});

test('hardens provider currency appended to a negative numeric display', async () => {
  const csv = await createScannerCsv({
    rows: [{ ...row, change: -1, currency: '+WEBSERVICE("https://evil.invalid")' }],
    columns: [{ key: 'change', label: 'Change', format: 'change' }],
    title: 'All markets',
    viewLabel: 'Custom',
    generatedAt: new Date('2026-08-12T10:20:30.000Z'),
  });
  assert.match(csv, /"'-1 \+WEBSERVICE\(""https:\/\/evil\.invalid""\)"/);
});

test('reconnects a serialized S/R column to its active filter', () => {
  const filter: ScannerFieldFilter = {
    field: 'srResistanceDistance',
    operator: 'between',
    value: '0',
    valueTo: '2',
    length: '15',
    length2: '15',
    timeframe: '1D',
  };
  const columns = parseScannerExportColumns(
    [
      {
        key: 'srResistanceDistance',
        label: '% to R',
        sublabel: '15/15 1D',
        format: 'percent',
        levelFilterIdentity: scannerFilterIdentity(filter),
      },
    ],
    [filter],
  );
  assert.ok(columns);
  assert.equal(formatScannerTableValue(row, columns[0]), '+1.00%');
});

test('reconnects a serialized S/R Vol column to its timeframe-specific filter', () => {
  const filter: ScannerFieldFilter = {
    field: 'srVolumeResistanceDistance',
    operator: 'between',
    value: '0',
    valueTo: '3',
    timeframe: '1D',
  };
  const columns = parseScannerExportColumns(
    [
      {
        key: 'srVolumeResistanceDistance',
        label: 'Vol % to R',
        sublabel: '1D',
        format: 'percent',
        levelFilterIdentity: scannerFilterIdentity(filter),
      },
    ],
    [filter],
  );
  assert.ok(columns);
  assert.equal(formatScannerTableValue(row, columns[0]), '+2.00%');
});

test('reconnects a serialized S/R Vol strength column to its chip and its strength floor', () => {
  const filter: ScannerFieldFilter = {
    field: 'srVolumeResistanceDistance',
    operator: 'between',
    value: '0',
    valueTo: '3',
  };
  // The default floor adds no sublabel, because it screens nothing out.
  const serialized = {
    key: 'srVolumeResistanceDistance:strength',
    label: 'Level strength',
    format: 'levelStrength',
    levelFilterIdentity: scannerFilterIdentity(filter),
  };
  const columns = parseScannerExportColumns([serialized], [filter]);
  assert.ok(columns);
  assert.equal(columns[0].format, 'levelStrength');
  // The zone is rated 4 and both the daily and weekly timeframes found it.
  assert.equal(formatScannerTableValue(row, columns[0]), '4 DW');

  // The same column beside a chip asking for more strength than the zone has rates nothing.
  const strong: ScannerFieldFilter = { ...filter, minStrength: '8' };
  const strongColumns = parseScannerExportColumns(
    [{ ...serialized, sublabel: '\u22658', levelFilterIdentity: scannerFilterIdentity(strong) }],
    [strong],
  );
  assert.ok(strongColumns);
  assert.equal(formatScannerTableValue(row, strongColumns[0]), '\u2014');

  // It is refused without the chip it belongs to, and under any other format.
  assert.equal(parseScannerExportColumns([serialized], []), null);
  assert.equal(parseScannerExportColumns([{ ...serialized, format: 'percent' }], [filter]), null);
  assert.equal(
    parseScannerExportColumns(
      [{ ...serialized, levelFilterIdentity: scannerFilterIdentity(strong) }],
      [filter],
    ),
    null,
  );
});

test('reconnects Supertrend evidence columns and preserves their display semantics', async () => {
  const filter: ScannerFieldFilter = {
    field: 'supertrend',
    operator: 'is',
    value: 'up',
    timeframe: '60',
    trendAge: '1',
  };
  const supertrendColumns: ScannerTableColumn[] = [
    {
      key: scannerSupertrendDirectionColumn('60'),
      label: 'Supertrend',
      sublabel: '1h Direction',
      format: 'trendDirection',
    },
    {
      key: scannerSupertrendAgeColumn('60'),
      label: 'Trend age',
      sublabel: '1h Candles',
      format: 'trendAge',
    },
  ];
  const columns = parseScannerExportColumns(serializeScannerExportColumns(supertrendColumns), [
    filter,
  ]);
  assert.ok(columns);

  const firstCandleRow: ScannerRow = {
    ...row,
    technicals: {
      ...row.technicals,
      [scannerSupertrendDirectionColumn('60')]: 1,
      [scannerSupertrendAgeColumn('60')]: 1,
    },
  };
  assert.deepEqual(
    columns.map((column) => formatScannerTableValue(firstCandleRow, column)),
    ['Up', '1'],
  );

  const overflowRow: ScannerRow = {
    ...firstCandleRow,
    technicals: {
      ...firstCandleRow.technicals,
      [scannerSupertrendDirectionColumn('60')]: -1,
      [scannerSupertrendAgeColumn('60')]: 101,
    },
  };
  assert.deepEqual(
    columns.map((column) => formatScannerTableValue(overflowRow, column)),
    ['Down', '100+'],
  );

  const csv = await createScannerCsv({
    rows: [firstCandleRow],
    columns,
    title: 'Fresh Supertrend flips',
    viewLabel: 'Custom',
    generatedAt: new Date('2026-08-12T10:20:30.000Z'),
  });
  assert.match(csv, /"Supertrend \(1h Direction\)","Trend age \(1h Candles\)"/);
  assert.match(csv, /"Up","1"/);
});

test('rejects forged or mismatched Supertrend export columns', () => {
  const filter: ScannerFieldFilter = {
    field: 'supertrend',
    operator: 'is',
    value: 'up',
    timeframe: '60',
  };
  const directionColumn = {
    key: scannerSupertrendDirectionColumn('60'),
    label: 'Supertrend',
    format: 'trendDirection',
  };
  assert.equal(parseScannerExportColumns([directionColumn], []), null);
  assert.equal(
    parseScannerExportColumns([{ ...directionColumn, format: 'trendAge' }], [filter]),
    null,
  );
});

test('reconnects a per-timeframe Change % column to its active filter', async () => {
  const filter: ScannerFieldFilter = {
    field: 'changePercent',
    operator: 'gte',
    value: '2',
    timeframe: '1W',
  };
  const columns = parseScannerExportColumns(
    [{ key: 'change|1W', label: 'Chg %', sublabel: '1W', format: 'percent' }],
    [filter],
  );
  assert.ok(columns);

  const weeklyRow: ScannerRow = { ...row, technicals: { 'change|1W': 4.25 } };
  assert.equal(formatScannerTableValue(weeklyRow, columns[0]!), '+4.25%');
  assert.equal(formatScannerTableValue(row, columns[0]!), '—');

  const csv = await createScannerCsv({
    rows: [weeklyRow],
    columns,
    title: 'Weekly movers',
    viewLabel: 'Custom',
    generatedAt: new Date('2026-08-12T10:20:30.000Z'),
  });
  assert.match(csv, /"Chg % \(1W\)"/);
  assert.match(csv, /"\+4\.25%"/);
});

test('rejects forged or mismatched Change % export columns', () => {
  const filter: ScannerFieldFilter = {
    field: 'changePercent',
    operator: 'gte',
    value: '2',
    timeframe: '1W',
  };
  const changeColumn = { key: 'change|1W', label: 'Chg %', format: 'percent' };
  assert.equal(parseScannerExportColumns([changeColumn], []), null);
  // The daily default has no dynamic column: it rides the fixed `changePercent` key.
  assert.equal(parseScannerExportColumns([changeColumn], [{ ...filter, timeframe: '1D' }]), null);
  assert.equal(parseScannerExportColumns([{ ...changeColumn, format: 'change' }], [filter]), null);
});

test('reconnects a Price range column to the applied chip on its window', async () => {
  const filter: ScannerFieldFilter = {
    field: 'priceRangePercent',
    operator: 'lte',
    value: '10',
    length: '30D',
  };
  const columns = parseScannerExportColumns(
    [{ key: 'priceRange|30D', label: 'Price range', sublabel: '30 days', format: 'percent' }],
    [filter],
  );
  assert.ok(columns);

  const tightRow: ScannerRow = { ...row, technicals: { 'High.30D': 108, 'Low.30D': 100 } };
  assert.equal(formatScannerTableValue(tightRow, columns[0]!), '+8.00%');
  assert.equal(formatScannerTableValue(row, columns[0]!), '—');

  const csv = await createScannerCsv({
    rows: [tightRow],
    columns,
    title: 'Tight bases',
    viewLabel: 'Custom',
    generatedAt: new Date('2026-11-13T10:20:30.000Z'),
  });
  assert.match(csv, /"Price range \(30 days\)"/);
  assert.match(csv, /"\+8\.00%"/);
});

test('rejects forged or mismatched Price range export columns', () => {
  const filter: ScannerFieldFilter = {
    field: 'priceRangePercent',
    operator: 'lte',
    value: '10',
    length: '30D',
  };
  const rangeColumn = { key: 'priceRange|30D', label: 'Price range', format: 'percent' };
  assert.equal(parseScannerExportColumns([rangeColumn], []), null);
  // Another window's levels are not loaded by this chip.
  assert.equal(
    parseScannerExportColumns([{ ...rangeColumn, key: 'priceRange|1M' }], [filter]),
    null,
  );
  assert.equal(
    parseScannerExportColumns([{ ...rangeColumn, key: 'priceRange|30' }], [filter]),
    null,
  );
  assert.equal(parseScannerExportColumns([{ ...rangeColumn, format: 'price' }], [filter]), null);
  // A chip that screens nothing loads nothing either.
  assert.equal(parseScannerExportColumns([rangeColumn], [{ ...filter, value: '-1' }]), null);
});

test('reconnects a per-timeframe Gap % column to its own filter only', () => {
  const filter: ScannerFieldFilter = {
    field: 'gapPercent',
    operator: 'gte',
    value: '1',
    timeframe: '1W',
  };
  const gapColumn = { key: 'gap|1W', label: 'Gap %', sublabel: '1W', format: 'percent' };
  const columns = parseScannerExportColumns([gapColumn], [filter]);
  assert.ok(columns);
  const weeklyRow: ScannerRow = { ...row, technicals: { 'gap|1W': 1.5 } };
  assert.equal(formatScannerTableValue(weeklyRow, columns[0]!), '+1.50%');
  // A weekly Change % chip does not vouch for the weekly gap column.
  assert.equal(
    parseScannerExportColumns([gapColumn], [{ ...filter, field: 'changePercent' }]),
    null,
  );
});

test('accepts the current Custom and Income statement view columns', () => {
  const columns = parseScannerExportColumns(
    [
      { key: 'sector', label: 'Sector', format: 'text' },
      { key: 'revenueGrowth', label: 'Revenue growth', format: 'percent' },
    ],
    [],
  );
  assert.ok(columns);
  assert.deepEqual(
    columns.map((column) => column.key),
    ['sector', 'revenueGrowth'],
  );
});

test('exports the Overview view, its Country and Listing type columns included', () => {
  const viewColumns = TABLE_COLUMNS.overview;
  assert.deepEqual(
    viewColumns.filter(({ key }) => key === 'country' || key === 'listingType'),
    [
      { key: 'country', label: 'Country', format: 'text' },
      { key: 'listingType', label: 'Listing type', format: 'text' },
    ],
  );
  const columns = parseScannerExportColumns(serializeScannerExportColumns(viewColumns), []);
  assert.ok(columns);
  assert.deepEqual(
    columns.filter(({ key }) => key !== 'name').map(({ key, format }) => [key, format]),
    viewColumns.map(({ key, format }) => [key, format]),
  );
});

test('exports every column of the Extended hours view in its table format', () => {
  const viewColumns = TABLE_COLUMNS.extendedHours;
  const columns = parseScannerExportColumns(serializeScannerExportColumns(viewColumns), []);
  assert.ok(columns);
  assert.deepEqual(
    columns.map((column) => column.key),
    [
      'symbol',
      'name',
      'premarketPrice',
      'premarketChangePercent',
      'premarketGapPercent',
      'premarketVolume',
      'price',
      'changePercent',
      'gapPercent',
      'volume',
      'volumeChangePercent',
      'postmarketPrice',
      'postmarketChangePercent',
      'postmarketVolume',
    ],
  );
  const formats = new Map(columns.map((column) => [column.key, column.format] as const));
  assert.equal(formats.get('premarketPrice'), 'price');
  assert.equal(formats.get('premarketGapPercent'), 'percent');
  assert.equal(formats.get('gapPercent'), 'percent');
  assert.equal(formats.get('volumeChangePercent'), 'percent');
  assert.equal(formats.get('postmarketPrice'), 'price');
  // The export replaces the client's format with its own, so the two tables must agree.
  for (const viewColumn of viewColumns) {
    assert.equal(formats.get(viewColumn.key), viewColumn.format, viewColumn.key);
  }
  assert.equal(columns.length, 14);
  assert.ok(columns.length <= SCANNER_PDF_MAX_COLUMNS);

  // Live AAPL at 2026-10-01 14:22Z: pre-market close 330, gap -0.10210, post-market not yet open.
  const extendedRow: ScannerRow = { ...row, premarketPrice: 330, premarketGapPercent: -0.1021 };
  const cell = (key: string) =>
    formatScannerTableValue(extendedRow, columns.find((column) => column.key === key)!);
  assert.equal(cell('premarketPrice'), '330.00 USD');
  assert.equal(cell('premarketGapPercent'), '\u22120.10%');
  assert.equal(cell('postmarketPrice'), '—');
});

test('accepts every dynamic S/R column a valid scanner state can display', () => {
  const filters = Array.from(
    { length: 100 },
    (_, index): ScannerFieldFilter => ({
      field: index % 2 === 0 ? 'srResistanceDistance' : 'srSupportDistance',
      operator: 'between',
      value: '0',
      valueTo: '2',
      length: String((index % 100) + 1),
      length2: String(((index + 1) % 100) + 1),
      timeframe: '1D',
    }),
  );
  const serialized = serializeScannerExportColumns([
    ...visibleColumns,
    ...filters.map(
      (filter): ScannerTableColumn => ({
        key: filter.field as 'srResistanceDistance' | 'srSupportDistance',
        label: filter.field === 'srResistanceDistance' ? '% to R' : '% to S',
        format: 'percent',
        levelFilterIdentity: scannerFilterIdentity(filter),
      }),
    ),
  ]);
  const columns = parseScannerExportColumns(serialized, filters);
  assert.ok(columns);
  assert.equal(columns.length, 104);
});

test('bounds report work by both rows and selected cells', () => {
  assert.equal(scannerExportRowLimit('csv', 13), 50_000);
  assert.equal(scannerExportRowLimit('pdf', 13), 2_000);
  assert.equal(scannerExportRowLimit('csv', 104), 19_230);
  assert.equal(scannerExportRowLimit('pdf', 104), 769);
  assert.equal(SCANNER_PDF_MAX_COLUMNS, 16);
});

test('stops CSV generation when its request is cancelled', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    createScannerCsv(
      {
        rows: [row],
        columns: visibleColumns,
        title: 'All markets',
        viewLabel: 'Custom',
        generatedAt: new Date('2026-08-12T10:20:30.000Z'),
      },
      controller.signal,
    ),
    { name: 'AbortError' },
  );
});

test('bounds protected export work below its admission lease and distinguishes cancellation', async () => {
  assert.ok(SCANNER_EXPORT_OPERATION_TIMEOUT_MS < SCANNER_EXPORT_ADMISSION_LEASE_MS);
  assert.equal(SCANNER_EXPORT_ADMISSION_LEASE_MS - SCANNER_EXPORT_OPERATION_TIMEOUT_MS, 60_000);

  const request = new AbortController();
  const cancelled = createScannerExportAbortContext(request.signal, 60_000);
  request.abort();
  assert.equal(cancelled.signal.aborted, true);
  assert.equal(cancelled.cause(), 'cancelled');
  cancelled.dispose();

  const timedOut = createScannerExportAbortContext(new AbortController().signal, 1);
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  assert.equal(timedOut.signal.aborted, true);
  assert.equal(timedOut.cause(), 'timed-out');
  await assert.rejects(
    createScannerCsv(
      {
        rows: [row],
        columns: visibleColumns,
        title: 'All markets',
        viewLabel: 'Custom',
        generatedAt: new Date('2026-08-12T10:20:30.000Z'),
      },
      timedOut.signal,
    ),
    { name: 'TimeoutError' },
  );
  timedOut.dispose();

  const disposedRequest = new AbortController();
  const disposed = createScannerExportAbortContext(disposedRequest.signal, 1);
  disposed.dispose();
  disposedRequest.abort();
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  assert.equal(disposed.signal.aborted, false);
  assert.equal(disposed.cause(), null);
});

test('creates a Unicode-capable PDF and a deterministic safe filename', async () => {
  const columns = parseScannerExportColumns(serializeScannerExportColumns(visibleColumns), []);
  assert.ok(columns);
  const generatedAt = new Date('2026-08-12T10:20:30.000Z');
  const reportRows = Array.from({ length: 80 }, (_, index) => ({
    ...row,
    id: `${row.id}:${index}`,
    symbol: `${row.symbol}${index + 1}`,
  }));
  const pdf = await createScannerPdf({
    rows: reportRows,
    columns,
    title: 'Momentum leaders',
    viewLabel: 'Custom',
    generatedAt,
  });

  assert.equal(pdf.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.ok(pdf.byteLength > 2_000);
  assert.ok((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length > 1);
  assert.equal(
    scannerExportFilename('pdf', generatedAt),
    'tradingvoo-scanner-20260812-102030Z.pdf',
  );
});

test('stops PDF generation when its request is cancelled', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    createScannerPdf(
      {
        rows: [row],
        columns: visibleColumns,
        title: 'All markets',
        viewLabel: 'Custom',
        generatedAt: new Date('2026-08-12T10:20:30.000Z'),
      },
      controller.signal,
    ),
    { name: 'AbortError' },
  );
});

test('evaluates an index-restricted export against that index only', async () => {
  // Next resolves this build-time marker; the Node test runner needs the same empty module.
  const markerDirectory = mkdtempSync(join(tmpdir(), 'scanner-export-marker-'));
  const markerPath = join(markerDirectory, 'empty.cjs');
  writeFileSync(markerPath, 'module.exports = {};');
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'server-only') {
        return { url: pathToFileURL(markerPath).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  const originalFetch = globalThis.fetch;
  const originalEnv = {
    SCANNER_URL: process.env.SCANNER_URL,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY,
  };
  process.env.SCANNER_URL = 'https://scanner.example.test';
  process.env.SUPABASE_URL = 'https://supabase.example.test';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'publishable-test-key';
  const scannedIndexIds: unknown[] = [];
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('https://supabase.example.test/auth/v1/user')) {
      return Response.json({
        id: '00000000-0000-4000-8000-0000000000e2',
        aud: 'authenticated',
        role: 'authenticated',
      });
    }
    if (url === 'https://scanner.example.test/scan') {
      const { query } = JSON.parse(String(init?.body)) as { query: { indexIds?: unknown } };
      scannedIndexIds.push(query.indexIds);
      // The app's final query pass drops rows outside the requested index, so a dropped index
      // shows up as the non-member being exported.
      return Response.json({
        rows: [
          { ...row, indexIds: ['SP:SPX'] },
          { ...row, id: 'STOCK:OUTSIDE', symbol: 'OUTSIDE', indexIds: [] },
        ],
        total: 2,
        warnings: [],
      });
    }
    throw new Error(`Unexpected request to ${url}`);
  }) as typeof fetch;

  try {
    const { POST } = (await import('../app/api/scanner/export/[format]/route.ts')) as {
      POST: (
        request: Request,
        context: { params: Promise<{ format: string }> },
      ) => Promise<Response>;
    };
    const response = await POST(
      new Request('https://app.example.test/api/scanner/export/csv', {
        method: 'POST',
        headers: { authorization: 'Bearer valid-session', 'content-type': 'application/json' },
        body: JSON.stringify({
          columns: serializeScannerExportColumns(visibleColumns),
          filters: { ...DEFAULT_SCANNER_FILTERS, indexIds: ['SP:SPX'] },
          title: 'S&P 500',
          view: 'custom',
        }),
      }),
      { params: Promise.resolve({ format: 'csv' }) },
    );

    assert.equal(response.status, 200);
    assert.deepEqual(scannedIndexIds, [['SP:SPX']]);
    const csv = await response.text();
    assert.match(csv, /"TEST",/);
    assert.doesNotMatch(csv, /OUTSIDE/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    hooks.deregister();
    rmSync(markerDirectory, { recursive: true, force: true });
  }
});
