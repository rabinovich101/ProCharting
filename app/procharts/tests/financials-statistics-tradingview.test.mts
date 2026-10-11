import assert from 'node:assert/strict';
import { test } from 'node:test';

import { listTradingViewPeriodEnds } from '../../../packages/scanner-core/src/financials/tradingview-period-ends.ts';
import { listTrailingWindows, round4 } from '../features/financials/lib/statistics/period-math.ts';
import {
  buildPeriodCloseIndex,
  resolveLakePrice,
} from '../features/financials/lib/statistics/price-closes.ts';
import { buildStatisticsGuards } from '../features/financials/lib/statistics/statistics-guards.ts';
import { computeStatistics } from '../features/financials/lib/statistics/statistics-engine.ts';
import { buildTradingViewStatisticsInputs } from '../features/financials/lib/statistics/tradingview-inputs.ts';
import { FIXTURE_NOW_MS, loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

const tsm = loadReadyFixture('tsm');
const document = tsm.tradingview;
assert.ok(document);

const buildInputs = () => {
  const inputs = buildTradingViewStatisticsInputs(tsm);
  assert.ok(inputs);
  return inputs;
};

const computeTsm = () => {
  const inputs = buildInputs();
  return computeStatistics(inputs, {
    closes: buildPeriodCloseIndex(tsm.prices),
    price: resolveLakePrice(tsm.prices, FIXTURE_NOW_MS),
    guards: buildStatisticsGuards(tsm, inputs),
    tradingview: document,
  });
};

const annualIndex = (year: number) => document.annualPeriods.indexOf(year);

test('TradingView periods carry the period ends the scanner priced, so every close is found', () => {
  const inputs = buildInputs();
  const ends = listTradingViewPeriodEnds(document);
  assert.deepEqual(
    inputs.periods.annual.map((period) => period.end),
    ends.annual,
  );
  assert.deepEqual(
    inputs.periods.quarterly.map((period) => period.end),
    ends.quarterly,
  );
  assert.deepEqual(
    inputs.periods.annual
      .slice(-2)
      .map(({ id, fiscalYear, fiscalPeriod }) => ({ id, fiscalYear, fiscalPeriod })),
    [
      { id: 'FY2024', fiscalYear: 2024, fiscalPeriod: 'FY' },
      { id: 'FY2025', fiscalYear: 2025, fiscalPeriod: 'FY' },
    ],
  );
  // The lake (here Yahoo's public closes) starts in 2009 for this capture: every later end resolves.
  const closes = buildPeriodCloseIndex(tsm.prices);
  const priced = [...inputs.periods.annual, ...inputs.periods.quarterly].filter(
    (period) => period.end >= '2009-03-31',
  );
  assert.ok(priced.length > 40);
  for (const period of priced) assert.ok(closes.has(period.end), `${period.id} ${period.end}`);
  assert.equal(closes.get('2025-12-31'), 303.89);
});

test('four adjacent quarterly labels make a trailing window', () => {
  const inputs = buildInputs();
  const windows = listTrailingWindows(inputs.periods.quarterly);
  const latest = inputs.periods.quarterly.length - 1;
  assert.deepEqual(windows[latest], [latest - 3, latest - 2, latest - 1, latest]);
  assert.equal(inputs.periods.quarterly[latest].start, '2026-04-01');
  assert.equal(inputs.periods.quarterly[0].start, '');
  assert.equal(windows[2], null);
});

test('rows map to SEC ids; operating cash flow is free cash flow less capex', () => {
  const inputs = buildInputs();
  const fy2025 = annualIndex(2025);
  const revenue = document.annual['total-revenue']?.[fy2025] ?? null;
  assert.equal(inputs.readRow('total-revenue').annual[fy2025], revenue);
  const freeCashFlow = document.annual['free-cash-flow']?.[fy2025];
  const capex = document.annual['capital-expenditures']?.[fy2025];
  assert.ok(typeof freeCashFlow === 'number' && typeof capex === 'number' && capex < 0);
  assert.equal(
    inputs.readRow('cash-from-operating-activities').annual[fy2025],
    freeCashFlow - capex,
  );
  // Rows TradingView's history does not hold read as all null.
  assert.ok(inputs.readRow('total-equity').annual.every((value) => value === null));
  assert.ok(inputs.readRow('operating-income').quarterly.every((value) => value === null));
  assert.equal(inputs.currency, 'USD');
  assert.equal(inputs.periodEndShares, null);
});

test('weighted shares are net income over diluted EPS; ratios price them at the period end', () => {
  const inputs = buildInputs();
  const values = computeTsm();
  const fy2025 = annualIndex(2025);
  const netIncome = document.annual['net-income']?.[fy2025];
  const eps = document.annual['eps-diluted']?.[fy2025];
  const revenue = document.annual['total-revenue']?.[fy2025];
  assert.ok(
    typeof netIncome === 'number' && typeof eps === 'number' && typeof revenue === 'number',
  );
  assert.equal(inputs.weightedShares.annual[fy2025], netIncome / eps);
  const close = 303.89;
  assert.equal(values.annual['price-to-earnings'][fy2025], close / round4(eps));
  const priceToSales = values.annual['price-to-sales'][fy2025];
  assert.ok(priceToSales !== null);
  assert.ok(Math.abs(priceToSales - (close * (netIncome / eps)) / revenue) < 1e-9);
});

test('Current-only rows come from TradingView scalars: equity, debt, cash and the share count', () => {
  const inputs = buildInputs();
  const values = computeTsm();
  const { scalars } = document;
  const price = 453.31;
  const equity = scalars.total_equity_fq;
  const shares = scalars.total_shares_outstanding_fundamental;
  const debt = scalars.total_debt_fq;
  const cash = scalars.cash_n_short_term_invest_fq;
  assert.ok(
    typeof equity === 'number' &&
      typeof shares === 'number' &&
      typeof debt === 'number' &&
      typeof cash === 'number',
  );
  const latestShares = inputs.weightedShares.quarterly.at(-1);
  assert.ok(typeof latestShares === 'number');
  const close = (actual: number | null, expected: number, label: string) => {
    assert.ok(actual !== null, `${label} is null`);
    assert.ok(Math.abs(actual / expected - 1) < 1e-12, `${label}: ${actual} against ${expected}`);
  };
  close(values.current['total-common-shares-outstanding'], shares, 'shares');
  close(values.current['book-value-per-share'], equity / shares, 'BVPS');
  close(values.current['price-to-book'], price / (equity / shares), 'P/B');
  close(values.current['debt-to-equity'], debt / equity, 'D/E');
  close(values.current['cash-per-share'], cash / latestShares, 'cash per share');
  // No minority-interest or preferred term on this path.
  close(values.current['enterprise-value'], price * latestShares + debt - cash, 'EV');
  // History has no equity or cash: those rows are null before Current.
  assert.ok(values.annual['price-to-book'].every((value) => value === null));
  assert.ok(values.annual['enterprise-value'].every((value) => value === null));
});

test('an unparseable quarterly label leaves the table without quarterly columns', () => {
  const odd = structuredClone(tsm);
  assert.ok(odd.tradingview);
  odd.tradingview.quarterlyPeriods = odd.tradingview.quarterlyPeriods.map((label, index) =>
    index === 0 ? '2018-H2' : label,
  );
  const inputs = buildTradingViewStatisticsInputs(odd);
  assert.ok(inputs);
  assert.deepEqual(inputs.periods.quarterly, []);
  assert.deepEqual(inputs.readRow('total-revenue').quarterly, []);
  assert.equal(inputs.periods.annual.length, document.annualPeriods.length);
  assert.equal(buildTradingViewStatisticsInputs({ ...tsm, tradingview: null }), null);
});
