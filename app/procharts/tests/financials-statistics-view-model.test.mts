import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildStatisticsTabModel } from '../features/financials/lib/statistics-view-model.ts';
import type {
  FinancialsPeriodMode,
  StatisticsRow,
  StatisticsTableModel,
} from '../features/financials/types.ts';
import type { FinancialsReady, FinancialsSectionState } from '../types/financials.ts';
import { FIXTURE_NOW_MS, loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

const aaoi = loadReadyFixture('aaoi');

const buildTable = (
  response: FinancialsReady,
  period: FinancialsPeriodMode = 'annual',
  options: { isPolling?: boolean; isDepositaryReceipt?: boolean } = {},
): StatisticsTableModel => {
  const model = buildStatisticsTabModel({
    response,
    period,
    isPolling: options.isPolling ?? false,
    isDepositaryReceipt: options.isDepositaryReceipt ?? false,
    nowMs: FIXTURE_NOW_MS,
  });
  assert.equal(model.kind, 'ready');
  return model.table;
};

const rowsOf = (table: StatisticsTableModel): StatisticsRow[] =>
  table.groups.flatMap((group) => group.rows);

const findRow = (table: StatisticsTableModel, id: string): StatisticsRow => {
  const row = rowsOf(table).find((candidate) => candidate.id === id);
  assert.ok(row, `no row ${id}`);
  return row;
};

const legible = (text: string) => text.replaceAll(' ', ' ');
const texts = (row: StatisticsRow) => row.cells.map((cell) => legible(cell.text));

const withSections = (
  response: FinancialsReady,
  sections: Partial<
    Record<'statements' | 'tradingview' | 'prices', FinancialsSectionState | undefined>
  >,
): FinancialsReady => ({ ...response, sections: { ...response.sections, ...sections } });

test('SEC Annual: 37 rows in six groups, gallery labels verbatim, columns then Current', () => {
  const table = buildTable(aaoi);
  assert.equal(table.source, 'sec');
  assert.equal(table.currency, 'USD');
  assert.deepEqual(table.availablePeriods, ['annual', 'quarterly']);
  assert.deepEqual(
    table.groups.map((group) => [group.label, group.rows.length]),
    [
      ['Key stats', 4],
      ['Valuation ratios', 6],
      ['Profitability ratios', 7],
      ['Liquidity ratios', 4],
      ['Solvency ratios', 4],
      ['Per share metrics', 12],
    ],
  );
  assert.equal(rowsOf(table).length, 37);
  assert.deepEqual(
    rowsOf(table)
      .slice(0, 10)
      .map((row) => row.label),
    [
      'Total common shares outstanding',
      'Free float',
      'Number of employees',
      'Number of shareholders',
      'Price to earnings ratio',
      'Price to sales ratio',
      'Price to cash flow ratio',
      'Price to book ratio',
      'Enterprise value',
      'Enterprise value to EBITDA ratio',
    ],
  );
  // FY2014–FY2025, then Current.
  assert.equal(table.columns.length, 13);
  assert.deepEqual(table.columns[0], {
    id: 'FY2014',
    kind: 'period',
    label: '2014',
    dateLabel: 'Dec 2014',
  });
  assert.deepEqual(table.columns.slice(-2), [
    { id: 'FY2025', kind: 'period', label: '2025', dateLabel: 'Dec 2025' },
    { id: 'current', kind: 'current', label: 'Current', dateLabel: null },
  ]);
  assert.equal(table.unitNote, null);
  assert.deepEqual(table.price, { source: 'lake-settled', close: 105.9, date: '2026-10-08' });
});

test('cells print TradingView figures: compact, two decimals, U+2212, plain integers', () => {
  const table = buildTable(aaoi);
  // 2024, 2025, Current.
  const newest = (id: string) => texts(findRow(table, id)).slice(-3);
  assert.deepEqual(newest('total-common-shares-outstanding'), ['49.39 M', '75.00 M', '84.39 M']);
  assert.deepEqual(newest('free-float'), ['—', '—', '80.53 M']);
  assert.deepEqual(newest('number-of-employees'), ['—', '—', '4.69 K']);
  assert.deepEqual(newest('number-of-shareholders'), ['—', '—', '58']);
  assert.deepEqual(newest('price-to-sales'), ['6.14', '4.60', '14.49']);
  assert.deepEqual(newest('price-to-earnings'), ['—', '—', '—']);
  assert.equal(findRow(table, 'return-on-assets').cells.at(-2)?.text, '−4.46');
  assert.equal(findRow(table, 'number-of-shareholders').format, 'count');
});

test("head counts drop trailing zeros, as TradingView's do", () => {
  const newest = (table: StatisticsTableModel, id: string) => texts(findRow(table, id)).slice(-2);
  const aapl = buildTable(loadReadyFixture('aapl'));
  assert.equal(findRow(aapl, 'number-of-employees').format, 'count');
  assert.deepEqual(newest(aapl, 'number-of-employees'), ['—', '166 K']);
  assert.deepEqual(newest(aapl, 'number-of-shareholders'), ['—', '22.43 K']);
  assert.deepEqual(newest(buildTable(loadReadyFixture('ko')), 'number-of-employees'), [
    '—',
    '65.9 K',
  ]);
});

test('badges: Current-only TradingView rows on an SEC table; none elsewhere', () => {
  const table = buildTable(aaoi);
  for (const row of rowsOf(table)) {
    const expected = ['free-float', 'number-of-employees', 'number-of-shareholders'].includes(
      row.id,
    )
      ? 'tradingview-current'
      : null;
    assert.equal(row.badge, expected, row.id);
  }
  // A multi-class issuer's weighted-share rows rest on TradingView's per-class figures.
  const brk = buildTable(loadReadyFixture('brk-b'));
  assert.equal(findRow(brk, 'price-to-earnings').badge, 'tradingview-per-class');
  assert.equal(findRow(brk, 'cash-per-share').badge, 'tradingview-per-class');
  assert.equal(findRow(brk, 'price-to-book').badge, null);
  assert.equal(findRow(brk, 'return-on-equity').badge, null);
  assert.deepEqual(texts(findRow(brk, 'price-to-book')), ['—', '—', '—']);
});

test('the chart: P/E then P/CF over the period columns only; P/S is the row before the chart', () => {
  const table = buildTable(loadReadyFixture('aapl'));
  assert.deepEqual(
    table.chartSeries.map(({ rowId, label, colorVar }) => ({ rowId, label, colorVar })),
    [
      { rowId: 'price-to-earnings', label: 'Price to earnings ratio', colorVar: '--viz-series-1' },
      {
        rowId: 'price-to-cash-flow',
        label: 'Price to cash flow ratio',
        colorVar: '--viz-series-2',
      },
    ],
  );
  assert.deepEqual(
    table.chartColumns.map((column) => column.label),
    ['2020', '2021', '2022', '2023', '2024', '2025'],
  );
  assert.equal(table.chartSeries[0].values.length, 6);
  assert.equal(table.chartSeries[0].values[2], findRow(table, 'price-to-earnings').cells[2].value);
  assert.equal(findRow(table, 'price-to-earnings').chartSeries, 0);
  assert.equal(findRow(table, 'price-to-cash-flow').chartSeries, 1);
  assert.equal(findRow(table, 'price-to-sales').isBeforeCharted, true);
  assert.equal(findRow(table, 'number-of-shareholders').isBeforeCharted, false);
  assert.equal(findRow(table, 'price-to-book').isBeforeCharted, false);
});

test('Quarterly: 34 rows (Key stats keeps one), quarter labels, the same Current column', () => {
  const annual = buildTable(aaoi, 'annual');
  const quarterly = buildTable(aaoi, 'quarterly');
  assert.equal(rowsOf(quarterly).length, 34);
  assert.deepEqual(
    quarterly.groups[0].rows.map((row) => row.id),
    ['total-common-shares-outstanding'],
  );
  assert.equal(quarterly.columns.at(-2)?.label, "Q2 '26");
  assert.equal(quarterly.columns.at(-2)?.dateLabel, 'Jun 2026');
  assert.deepEqual(texts(findRow(quarterly, 'price-to-sales')).slice(-4), [
    '5.38',
    '12.68',
    '20.28',
    '14.49',
  ]);
  assert.equal(
    findRow(quarterly, 'price-to-sales').cells.at(-1)?.text,
    findRow(annual, 'price-to-sales').cells.at(-1)?.text,
  );
});

test('a mode with no columns falls back to the one that has them', () => {
  const quartersOnly = structuredClone(aaoi);
  assert.ok(quartersOnly.statements);
  quartersOnly.statements.periods.annual = [];
  for (const rows of Object.values(quartersOnly.statements.statements)) {
    for (const row of rows) row.annual = [];
  }
  // A quarters-only filer (ExxonMobil Holdings) has SEC quarters while Statements reads
  // TradingView: Statistics gates on the SEC document, not on `statementSource`.
  quartersOnly.statementSource = 'tradingview';
  const table = buildTable(quartersOnly, 'annual');
  assert.equal(table.source, 'sec');
  assert.equal(table.period, 'quarterly');
  assert.deepEqual(table.availablePeriods, ['quarterly']);
});

test('readiness: the skeleton while any source loads, then the table without the late source', () => {
  const pendingTradingView = withSections(aaoi, { tradingview: 'pending' });
  assert.deepEqual(
    buildStatisticsTabModel({
      response: pendingTradingView,
      period: 'annual',
      isPolling: true,
      isDepositaryReceipt: false,
      nowMs: FIXTURE_NOW_MS,
    }),
    { kind: 'loading' },
  );
  const pendingPrices = withSections(aaoi, { prices: 'pending' });
  assert.equal(
    buildStatisticsTabModel({
      response: pendingPrices,
      period: 'annual',
      isPolling: true,
      isDepositaryReceipt: false,
      nowMs: FIXTURE_NOW_MS,
    }).kind,
    'loading',
  );
  // Past the poll cap (not polling): TradingView reads unavailable. No TV cells, no guards.
  const unguarded = buildTable(pendingTradingView, 'annual', { isPolling: false });
  assert.ok(texts(findRow(unguarded, 'free-float')).every((text) => text === '—'));
  assert.notEqual(findRow(unguarded, 'price-to-sales').cells.at(-1)?.value, null);
  // Prices pending past the cap: price rows —, the rest renders.
  const noPrices = buildTable(pendingPrices, 'annual', { isPolling: false });
  assert.ok(texts(findRow(noPrices, 'price-to-sales')).every((text) => text === '—'));
  assert.equal(noPrices.price, null);
  assert.notEqual(findRow(noPrices, 'revenue-per-share').cells.at(-2)?.value, null);
});

test('an older scanner (no prices section) renders with price rows —', () => {
  const oldScanner = structuredClone(aaoi);
  delete oldScanner.sections.prices;
  delete oldScanner.prices;
  const table = buildTable(oldScanner);
  assert.ok(texts(findRow(table, 'price-to-sales')).every((text) => text === '—'));
  assert.ok(texts(findRow(table, 'enterprise-value')).every((text) => text === '—'));
  assert.notEqual(findRow(table, 'net-margin').cells.at(-2)?.value, null);
});

test('a TradingView table for a company without SEC statements (TSM, a 20-F ADR)', () => {
  const tsm = loadReadyFixture('tsm');
  const table = buildTable(tsm, 'annual', { isDepositaryReceipt: true });
  assert.equal(table.source, 'tradingview');
  assert.equal(table.unitNote, 'USD · per ADR');
  assert.ok(rowsOf(table).every((row) => row.badge === null));
  assert.deepEqual(
    table.groups.map((group) => [group.label, group.rows.map((row) => row.id)]),
    [
      [
        'Key stats',
        [
          'total-common-shares-outstanding',
          'free-float',
          'number-of-employees',
          'number-of-shareholders',
        ],
      ],
      [
        'Valuation ratios',
        [
          'price-to-earnings',
          'price-to-sales',
          'price-to-cash-flow',
          'price-to-book',
          'enterprise-value',
          'enterprise-value-to-ebitda',
        ],
      ],
      ['Profitability ratios', ['return-on-assets', 'gross-margin', 'ebitda-margin', 'net-margin']],
      ['Liquidity ratios', ['asset-turnover']],
      ['Solvency ratios', ['debt-to-assets', 'debt-to-equity']],
      [
        'Per share metrics',
        [
          'revenue-per-share',
          'operating-cash-flow-per-share',
          'free-cash-flow-per-share',
          'ebitda-per-share',
          'book-value-per-share',
          'total-debt-per-share',
          'cash-per-share',
          'capex-per-share',
        ],
      ],
    ],
  );
  // Static period names over TradingView's month-anchored period ends; Current has no date line.
  assert.equal(table.columns.at(-2)?.label, '2025');
  assert.equal(table.columns.at(-2)?.dateLabel, 'Dec 2025');
  assert.equal(table.columns.at(-1)?.dateLabel, null);
  const quarterly = buildTable(tsm, 'quarterly');
  assert.deepEqual(
    quarterly.columns.slice(-3).map(({ label, dateLabel }) => [label, dateLabel]),
    [
      ["Q1 '26", 'Mar 2026'],
      ["Q2 '26", 'Jun 2026'],
      ['Current', null],
    ],
  );
  // Current-only rows: history —, a Current value from TradingView's scalars.
  for (const id of [
    'price-to-book',
    'enterprise-value',
    'debt-to-equity',
    'book-value-per-share',
    'cash-per-share',
  ]) {
    const row = findRow(table, id);
    assert.ok(
      row.cells.slice(0, -1).every((cell) => cell.value === null),
      id,
    );
    assert.notEqual(row.cells.at(-1)?.value, null, id);
  }
  assert.equal(
    findRow(table, 'total-common-shares-outstanding').cells.at(-1)?.value,
    5_186_480_000,
  );
  // History rows priced at TradingView's period ends.
  assert.notEqual(findRow(table, 'price-to-sales').cells.at(-2)?.value, null);
  assert.notEqual(findRow(table, 'price-to-earnings').cells.at(-1)?.value, null);
  assert.equal(table.chartSeries.length, 2);
  assert.equal(rowsOf(buildTable(tsm, 'quarterly')).length, 22);
});

test('no SEC statements and no TradingView history: unavailable', () => {
  const tsm = loadReadyFixture('tsm');
  for (const response of [
    { ...tsm, tradingview: null },
    withSections(tsm, { tradingview: 'failed' }),
    { ...tsm, tradingview: tsm.tradingview && { ...tsm.tradingview, annualPeriods: [] } },
  ]) {
    assert.deepEqual(
      buildStatisticsTabModel({
        response,
        period: 'annual',
        isPolling: false,
        isDepositaryReceipt: true,
        nowMs: FIXTURE_NOW_MS,
      }),
      { kind: 'unavailable', reason: 'no-statements' },
    );
  }
});
