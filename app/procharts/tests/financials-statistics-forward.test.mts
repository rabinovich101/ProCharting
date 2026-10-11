import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readQuoteDocument } from '../features/financials/lib/quote-document.ts';
import { findTradingViewYearShift } from '../features/financials/lib/statement-view-model.ts';
import {
  buildForwardRatioInputs,
  type ForwardRatioInputs,
} from '../features/financials/lib/statistics/forward-ratios.ts';
import { resolveLakePrice } from '../features/financials/lib/statistics/price-closes.ts';
import { buildStatisticsTabModel } from '../features/financials/lib/statistics-view-model.ts';
import type {
  FinancialsPeriodMode,
  PriceBasis,
  StatisticsTableModel,
} from '../features/financials/types.ts';
import type { FinancialsReady } from '../types/financials.ts';
import { FIXTURE_NOW_MS, loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

// Oracles. TradingView's: its AAOI Statistics page (the gallery, financials-statistics.html),
// whose 66 Annual cells 2015–2025, 11 Quarterly Price to sales forward cells and Current 4.91,
// 4.80, 26.07, 32.69 and — equal its quote websocket capture (probe-forward §3), the capture the
// fixtures were built from. Fixture-derived (no TradingView page shows them): FY2014, the other
// Quarterly cells, Price to earnings forward Current 42.89 (TradingView's 49.62 divides the
// previous session's close), AAPL Price to book forward Current and every NVDA value.

const FORWARD_LABELS = [
  'Price to sales forward',
  'Price to earnings forward',
  'Price to book forward',
  'Enterprise value to EBITDA forward',
  'Enterprise value to EBIT forward',
  'Enterprise value to revenue forward',
];

const legible = (text: string) => text.replaceAll(' ', ' ');

const buildTable = (
  response: FinancialsReady,
  period: FinancialsPeriodMode = 'annual',
): StatisticsTableModel => {
  const model = buildStatisticsTabModel({
    response,
    period,
    isPolling: false,
    isDepositaryReceipt: false,
    nowMs: FIXTURE_NOW_MS,
  });
  assert.equal(model.kind, 'ready');
  return model.table;
};

/** Each forward row's printed cells, label first. */
const readForwardRows = (table: StatisticsTableModel): string[][] =>
  table.groups
    .flatMap((group) => group.rows)
    .filter((row) => FORWARD_LABELS.includes(row.label))
    .map((row) => [row.label, ...row.cells.map((cell) => legible(cell.text))]);

/** Label → its cells from `fromColumn` on, joined with " | ". */
const joinForwardRows = (table: StatisticsTableModel, fromColumn: number) =>
  Object.fromEntries(
    readForwardRows(table).map(([label, ...cells]) => [label, cells.slice(fromColumn).join(' | ')]),
  );

const columnIndex = (table: StatisticsTableModel, label: string): number => {
  const index = table.columns.findIndex((column) => column.label === label);
  assert.notEqual(index, -1, `no column ${label}`);
  return index;
};

/** The forward inputs of one answer, as the Statistics tab builds them. */
const buildInputsFor = (
  response: FinancialsReady,
  overrides: { price?: PriceBasis | null } = {},
): ForwardRatioInputs => {
  assert.ok(response.statements);
  const inputs = buildForwardRatioInputs({
    statements: response.statements,
    quote: readQuoteDocument(response, 'ready'),
    tradingview: response.tradingview,
    price:
      overrides.price === undefined
        ? resolveLakePrice(response.prices, FIXTURE_NOW_MS)
        : overrides.price,
  });
  assert.ok(inputs);
  return inputs;
};

const aaoi = loadReadyFixture('aaoi');

test('AAOI Annual 2015–2025: the 66 cells of TradingView page, Current at 105.90', () => {
  const table = buildTable(aaoi);
  assert.equal(table.columns.at(-1)?.label, 'Current');
  // 2015 … 2025, then Current.
  assert.deepEqual(joinForwardRows(table, columnIndex(table, '2015')), {
    'Price to sales forward':
      '1.09 | 1.07 | 2.82 | 1.60 | 1.01 | 0.88 | 0.62 | 0.23 | 2.48 | 3.38 | 2.00 | 4.91',
    'Price to earnings forward': '13.06 | 5.18 | 36.75 | — | — | — | — | — | — | — | — | 42.89',
    'Price to book forward':
      '1.54 | 1.35 | 2.10 | 0.99 | 1.03 | 0.86 | 0.63 | 0.34 | 5.54 | 8.67 | 4.82 | —',
    'Enterprise value to EBITDA forward':
      '14.04 | 3.37 | 16.10 | — | 3.13 K | — | — | — | — | — | 21.97 | 26.07',
    'Enterprise value to EBIT forward':
      '12.32 | 4.07 | 51.80 | — | — | — | — | — | — | — | 41.36 | 32.69',
    'Enterprise value to revenue forward':
      '1.18 | 1.05 | 2.70 | 1.76 | 1.33 | 1.38 | 1.11 | 0.76 | 2.74 | 3.63 | 2.03 | 4.80',
  });
  // The app also shows FY2014, which the gallery's frame crops (fixture-derived).
  assert.deepEqual(
    readForwardRows(table).map((cells) => cells[1 + columnIndex(table, '2014')]),
    ['0.91', '10.11', '1.10', '5.63', '8.43', '0.85'],
  );
});

test("AAOI Quarterly: Price to sales forward Q4 '23 … Q2 '26 as TradingView prints it", () => {
  const table = buildTable(aaoi, 'quarterly');
  const rows = readForwardRows(table);
  assert.equal(
    joinForwardRows(table, columnIndex(table, "Q4 '23"))['Price to sales forward'],
    '2.82 | 1.74 | 0.89 | 1.42 | 3.71 | 1.49 | 2.43 | 2.20 | 2.35 | 4.57 | 6.60 | 4.91',
  );
  // TradingView's quarterly labels start at 2018-Q3: older SEC quarters have no value.
  const firstLabelled = columnIndex(table, "Q3 '18");
  for (const [label, ...cells] of rows) {
    assert.ok(
      cells.slice(0, firstLabelled).every((text) => text === '—'),
      `${label} before Q3 '18`,
    );
  }
  // TradingView's own blanks stay blank (fixture-derived): no quarterly EPS consensus for AAOI,
  // and EV to EBIT only from Q4 '25.
  assert.ok(rows[1].slice(1, -1).every((text) => text === '—'));
  assert.deepEqual(rows[4].slice(-4), ['38.09', '40.43', '44.21', '32.69']);
  // Current is one column for both modes.
  const annual = readForwardRows(buildTable(aaoi));
  assert.deepEqual(
    rows.map((cells) => cells.at(-1)),
    annual.map((cells) => cells.at(-1)),
  );
});

test("NVDA: SEC FY2026 and 2027-Q2 read TradingView's labels 2025 and 2026-Q2", () => {
  const nvda = loadReadyFixture('nvda');
  assert.ok(nvda.statements && nvda.quote);
  assert.equal(findTradingViewYearShift(nvda.statements), 1);
  const inputs = buildInputsFor(nvda);
  const { forward } = nvda.quote;
  const annualIndex = nvda.statements.periods.annual.findIndex((period) => period.id === 'FY2026');
  const quarterIndex = nvda.statements.periods.quarterly.findIndex(
    (period) => period.id === '2027-Q2',
  );
  const tradingViewYear = forward.annualPeriods.indexOf('2025');
  const tradingViewQuarter = forward.quarterlyPeriods.indexOf('2026-Q2');
  assert.ok(annualIndex >= 0 && quarterIndex >= 0 && tradingViewYear >= 0);
  assert.ok(tradingViewQuarter >= 0);
  // TradingView has no year "2026" yet: a join on N − shift + 1 would print —.
  assert.equal(forward.annualPeriods.includes('2026'), false);
  for (const [id, key] of [
    ['price-to-sales-forward', 'price-to-sales'],
    ['price-to-earnings-forward', 'price-to-earnings'],
    ['enterprise-value-to-revenue-forward', 'enterprise-value-to-revenue'],
  ] as const) {
    const year = inputs.annual[id][annualIndex];
    assert.ok(year !== null, `${id} FY2026`);
    assert.equal(year, forward.annual[key]?.[tradingViewYear], id);
    const quarter = inputs.quarterly[id][quarterIndex];
    assert.ok(quarter !== null, `${id} 2027-Q2`);
    assert.equal(quarter, forward.quarterly[key]?.[tradingViewQuarter], id);
  }
  assert.equal(legible(readForwardRows(buildTable(nvda))[0].at(-2) ?? ''), '11.23');
});

test('Current re-prices at the settled close on TradingView share count and EV terms', () => {
  assert.ok(aaoi.tradingview);
  const { scalars } = aaoi.tradingview;
  const close = 105.9;
  const marketCap = (close * (scalars.market_cap_basic ?? 0)) / (scalars.close ?? 1);
  const enterpriseValue = marketCap + (scalars.sum_for_enterprise_value ?? 0);
  const { current } = buildInputsFor(aaoi);
  // 105.90 × 84,906,300 shares over the NTM revenue 1,830,095,430.
  assert.equal(current['price-to-sales-forward'], marketCap / 1_830_095_430);
  assert.equal(current['enterprise-value-to-revenue-forward'], enterpriseValue / 1_830_095_430);
  assert.equal(current['enterprise-value-to-ebitda-forward'], enterpriseValue / 336_853_000);
  assert.equal(current['enterprise-value-to-ebit-forward'], enterpriseValue / 268_663_250);
  assert.equal(current['price-to-earnings-forward'], close / 2.469354);
  // AAOI has fewer than four quarterly book-value estimates: no NTM estimate.
  assert.equal(current['price-to-book-forward'], null);

  // AAPL: 336.64 over the four quarters' book value per share, 37.210823 (fixture-derived).
  const aapl = loadReadyFixture('aapl');
  const aaplCurrent = buildInputsFor(aapl).current['price-to-book-forward'];
  assert.equal(aaplCurrent, 336.64 / 37.210823);
  assert.equal(readForwardRows(buildTable(aapl))[2].at(-1), '9.05');
});

test('Current needs a price, TradingView share count and USD estimates; history does not', () => {
  const noPrice = buildInputsFor(aaoi, { price: null });
  assert.ok(Object.values(noPrice.current).every((value) => value === null));
  assert.equal(noPrice.annual['price-to-sales-forward'].at(-1), 2.0001313584024984);

  // Without the scan document: no share count and no EV terms, so P/S and the EV rows go; P/E
  // divides the close alone.
  assert.ok(aaoi.statements);
  const withoutTradingView = buildForwardRatioInputs({
    statements: aaoi.statements,
    quote: readQuoteDocument(aaoi, 'ready'),
    tradingview: null,
    price: resolveLakePrice(aaoi.prices, FIXTURE_NOW_MS),
  });
  assert.ok(withoutTradingView);
  assert.deepEqual(withoutTradingView.current, {
    'price-to-sales-forward': null,
    'price-to-earnings-forward': 105.9 / 2.469354,
    'price-to-book-forward': null,
    'enterprise-value-to-ebitda-forward': null,
    'enterprise-value-to-ebit-forward': null,
    'enterprise-value-to-revenue-forward': null,
  });

  // Estimates in another currency than the USD close: Current —, TradingView's converted history
  // stays.
  const euro = structuredClone(aaoi);
  assert.ok(euro.quote);
  euro.quote.currency = 'EUR';
  const table = buildTable(euro);
  for (const [label, ...cells] of readForwardRows(table)) {
    assert.equal(cells.at(-1), '—', label);
  }
  assert.equal(readForwardRows(table)[0].at(-2), '2.00');
});

test('a missing or non-positive estimate prints —; so do unpublished ratios', () => {
  const quote = structuredClone(aaoi);
  assert.ok(quote.quote);
  quote.quote.forward.ntm.eps = -0.5;
  quote.quote.forward.ntm.revenue = 0;
  delete quote.quote.forward.annual['price-to-book'];
  const inputs = buildInputsFor(quote);
  assert.equal(inputs.current['price-to-earnings-forward'], null);
  assert.equal(inputs.current['price-to-sales-forward'], null);
  assert.equal(inputs.current['enterprise-value-to-revenue-forward'], null);
  assert.notEqual(inputs.current['enterprise-value-to-ebitda-forward'], null);
  assert.ok(inputs.annual['price-to-book-forward'].every((value) => value === null));
  assert.notEqual(inputs.quarterly['price-to-book-forward'].at(-3), null);
  // Without a quote document there are no forward inputs at all.
  assert.ok(aaoi.statements);
  assert.equal(
    buildForwardRatioInputs({
      statements: aaoi.statements,
      quote: null,
      tradingview: aaoi.tradingview,
      price: null,
    }),
    null,
  );
});

test("guards never blank them: TradingView's values are on its own basis", () => {
  // MNST, split after its last 10-Q: the share-based rows are —, the forward rows are not.
  const mnst = buildTable(loadReadyFixture('mnst'));
  assert.equal(mnst.guardNotes.length, 1);
  const priceToSales = mnst.groups
    .flatMap((group) => group.rows)
    .find((row) => row.id === 'price-to-sales');
  assert.ok(priceToSales?.cells.every((cell) => cell.text === '—'));
  for (const [label, ...cells] of readForwardRows(mnst)) {
    assert.ok(
      cells.every((text) => text !== '—'),
      label,
    );
  }
  // SEC figures in another currency blank the price rows, not the forward rows.
  const euro = structuredClone(aaoi);
  assert.ok(euro.statements);
  euro.statements.currency = 'EUR';
  assert.deepEqual(readForwardRows(buildTable(euro)), readForwardRows(buildTable(aaoi)));
});
