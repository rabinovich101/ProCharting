import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildPeriodCloseIndex,
  resolveLakePrice,
} from '../features/financials/lib/statistics/price-closes.ts';
import {
  listTrailingWindows,
  round4,
  sumWindow,
} from '../features/financials/lib/statistics/period-math.ts';
import type { ForwardRatioInputs } from '../features/financials/lib/statistics/forward-ratios.ts';
import { buildStatisticsGuards } from '../features/financials/lib/statistics/statistics-guards.ts';
import {
  STATISTICS_ROW_SPECS,
  computeStatistics,
  type StatisticsValues,
} from '../features/financials/lib/statistics/statistics-engine.ts';
import { buildSecStatisticsInputs } from '../features/financials/lib/statistics/statistics-inputs.ts';
import { buildTradingViewStatisticsInputs } from '../features/financials/lib/statistics/tradingview-inputs.ts';
import type { PriceBasis, StatisticsRowId } from '../features/financials/types.ts';
import type { FinancialsReady } from '../types/financials.ts';
import {
  COMPANY_FIXTURE_NAMES,
  FIXTURE_NOW_MS,
  loadReadyFixture,
} from './fixtures/financials/financials-fixtures.mts';

// Oracles are TradingView's own figures (tv-formulas §3, §7, §8; final-architecture §12.1): its
// AAOI Statistics table captured 2026-10-09, and its scanner's `*_fy` / `*_fq` / `*_ttm` columns
// captured 2026-10-10, which reproduce its latest FY and Current cells.

const lakePrice = (close: number): PriceBasis => ({
  source: 'lake-settled',
  close,
  date: '2026-10-09',
});

const computeFor = (response: FinancialsReady, price?: PriceBasis | null): StatisticsValues => {
  const inputs = buildSecStatisticsInputs(response) ?? buildTradingViewStatisticsInputs(response);
  assert.ok(inputs, `${response.symbol} has no inputs`);
  return computeStatistics(inputs, {
    closes: buildPeriodCloseIndex(response.prices),
    price: price === undefined ? resolveLakePrice(response.prices, FIXTURE_NOW_MS) : price,
    guards: buildStatisticsGuards(response, inputs),
    tradingview: response.tradingview,
  });
};

const columnOf = (response: FinancialsReady, mode: 'annual' | 'quarterly', id: string): number => {
  const periods = response.statements?.periods[mode] ?? [];
  const index = periods.findIndex((period) => period.id === id);
  assert.notEqual(index, -1, `${response.symbol} has no ${id}`);
  return index;
};

/** Two decimals, as the table prints them. */
const assertFigure = (actual: number | null, expected: number, label: string) => {
  assert.ok(actual !== null, `${label} is null`);
  assert.ok(Math.abs(actual - expected) <= 0.005 + 1e-9, `${label}: ${actual} against ${expected}`);
};

const assertClose = (actual: number | null, expected: number, tolerance: number, label: string) => {
  assert.ok(actual !== null, `${label} is null`);
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} against ${expected}`);
};

const aaoi = loadReadyFixture('aaoi');
const aapl = loadReadyFixture('aapl');
const jpm = loadReadyFixture('jpm');

test('AAPL Current P/E: settled close over TTM diluted EPS, the sum of four quarters', () => {
  const inputs = buildSecStatisticsInputs(aapl);
  assert.ok(inputs);
  const latest = columnOf(aapl, 'quarterly', '2026-Q3');
  const windows = listTrailingWindows(inputs.periods.quarterly);
  // 2025-Q4's EPS uses the day-weighted Q4 count (14,863,611,000).
  const ttmEps = sumWindow(inputs.dilutedEps.quarterly, windows[latest]);
  assert.ok(ttmEps !== null);
  assert.equal(round4(ttmEps), 8.7233);

  const values = computeFor(aapl);
  assert.equal(aapl.prices?.latest?.close, 336.64);
  // = scanner_fundamentals.peRatio and TradingView's `price_earnings_ttm`.
  assertClose(values.current['price-to-earnings'], 38.5909002327, 1e-9, 'AAPL Current P/E');
  assertClose(values.current['price-to-sales'], 10.6112, 1e-4, 'AAPL Current P/S');
  assertClose(values.current['price-to-cash-flow'], 33.761, 1e-4, 'AAPL Current P/CF');
});

test('AAPL annual price rows use the close at the Saturday year end (Friday 2024-09-27, 227.79)', () => {
  const values = computeFor(aapl);
  const fy2024 = columnOf(aapl, 'annual', 'FY2024');
  assertFigure(values.annual['price-to-earnings'][fy2024], 37.44, 'AAPL FY2024 P/E');
  assertFigure(values.annual['price-to-cash-flow'][fy2024], 29.68, 'AAPL FY2024 P/CF');
  // FY2025 at 255.46 (Friday 2025-09-26).
  assertFigure(
    values.annual['price-to-earnings'][columnOf(aapl, 'annual', 'FY2025')],
    34.22,
    'AAPL FY2025 P/E',
  );
});

/** Latest FY and Current cells against TradingView's `*_fy` and `*_fq` / `*_current` columns. */
const assertTradingViewColumns = (
  response: FinancialsReady,
  fiscalYear: string,
  expected: readonly [StatisticsRowId, number, number | null][],
) => {
  const values = computeFor(response);
  const index = columnOf(response, 'annual', fiscalYear);
  for (const [id, annual, current] of expected) {
    assertClose(values.annual[id][index], annual, 1e-4, `${response.symbol} ${fiscalYear} ${id}`);
    if (current !== null)
      assertClose(values.current[id], current, 1e-4, `${response.symbol} Current ${id}`);
  }
};

test('AAPL returns, liquidity, solvency and per-share rows reproduce TradingView to 1e-4', () => {
  assertTradingViewColumns(aapl, 'FY2025', [
    ['return-on-assets', 30.9325, 36.0764],
    ['return-on-equity', 171.4224, 148.7511],
    ['return-on-invested-capital', 70.6327, 78.8273],
    ['current-ratio', 0.8933, 1.0033],
    ['debt-to-equity', 1.5241, 0.7844],
    ['debt-to-assets', 0.3128, 0.2201],
    ['long-term-debt-to-total-assets', 0.2503, 0.1861],
    ['asset-turnover', 1.1493, 1.3062],
    ['revenue-per-share', 27.7354, 31.725],
    ['total-debt-per-share', 7.4895, 5.732],
    ['cash-per-share', 3.6453, 4.2406],
    ['capex-per-share', 0.8474, 0.6824],
    ['long-term-debt-to-total-equity', 1.2197, 0.6635],
  ]);
});

test('NVDA (January year end) and KO reproduce TradingView `*_fy` to 1e-4', () => {
  const nvda = loadReadyFixture('nvda');
  // SEC's FY2026 is the year to 2026-01-25 (TradingView's 2025).
  assertTradingViewColumns(nvda, 'FY2026', [
    ['return-on-assets', 75.418, 83.6763],
    ['return-on-equity', 101.4851, 117.2107],
    ['return-on-invested-capital', 93.5673, 102.3874],
    ['current-ratio', 3.9053, 4.5889],
    ['debt-to-equity', 0.0726, 0.1697],
    ['long-term-debt-to-total-assets', 0.0486, 0.1166],
    // Content revision 3 adds the marketable equity securities: `cash_per_share_fy` 62,556M /
    // 24,514M diluted and `_fq` 99,369M / 24,285M (captured 2026-10-11).
    ['cash-per-share', 2.5518, 4.0918],
  ]);
  // TradingView reads NVDA's reported Q4 count; ours is day-weighted: 28.9835 against 28.9839.
  assertClose(computeFor(nvda).current['price-to-earnings'], 28.9839, 1e-3, 'NVDA Current P/E');

  // KO's Current is blanked by the SEC lag (its SEC quarters end at Q1 '26): FY only.
  assertTradingViewColumns(loadReadyFixture('ko'), 'FY2025', [
    ['return-on-assets', 12.7646, null],
    ['return-on-equity', 45.9693, null],
    ['return-on-invested-capital', 18.224, null],
    ['current-ratio', 1.4588, null],
    ['debt-to-equity', 1.4677, null],
    ['debt-to-assets', 0.4504, null],
    ['long-term-debt-to-total-assets', 0.4152, null],
    // `book_tangible_per_share_fy`: (32,169 − 15,491 goodwill − 12,531 trademarks) M / 4,302 M.
    ['tangible-book-value-per-share', 0.964, null],
  ]);
});

test("NVDA's quarterly book value rows read its 10-Q equity statement's count (content revision 5)", () => {
  // TradingView's `total_shares_outstanding_fq_h` and `book_value_per_share_fq_h` (quote socket,
  // 2026-10-27), 2024-07-28 to 2026-07-26. The fixture reads the two 10-Q instances the worker
  // picks from its submissions file (2026-07-26, then 2025-10-26); the 10-Ks give the Q4 counts.
  // 2024-04-28 keeps —: its 10-Q is older than the trimmed submissions file.
  const nvda = loadReadyFixture('nvda');
  const values = computeFor(nvda);
  const read = (row: StatisticsRowId, id: string) =>
    values.quarterly[row][columnOf(nvda, 'quarterly', id)];
  for (const [id, shares, bookValue] of [
    ['2027-Q2', 24_147_000_000, 9.48292],
    ['2027-Q1', 24_221_000_000, 8.07043],
    ['2026-Q4', 24_304_000_000, 6.4719],
    ['2026-Q3', 24_305_000_000, 4.89187],
    ['2026-Q2', 24_347_000_000, 4.11266],
    ['2026-Q1', 24_388_000_000, 3.43788],
    ['2025-Q4', 24_477_000_000, 3.24088],
    ['2025-Q3', 24_508_000_000, 2.68888],
    ['2025-Q2', 24_562_000_000, 2.36776],
  ] as const) {
    assert.equal(read('total-common-shares-outstanding', id), shares, `${id} shares`);
    assertClose(read('book-value-per-share', id), bookValue, 1e-4, `${id} book value per share`);
  }
  assert.equal(read('book-value-per-share', '2025-Q1'), null);
  // Current: TradingView's `total_shares_outstanding_current` is the 10-Q cover's 24,100M
  // (2026-08-21); its Current book value keeps the quarter-end 24,147M.
  assert.equal(values.current['total-common-shares-outstanding'], 24_100_000_000, 'Current shares');
  assertClose(values.current['book-value-per-share'], 9.48292, 1e-4, 'Current book value');
  for (const row of [
    'price-to-book',
    'tangible-book-value-per-share',
    'net-current-asset-value-per-share',
    'working-capital-per-share',
  ] as const) {
    assert.notEqual(read(row, '2027-Q2'), null, `${row} Q2 '27`);
  }
});

test("a cover that counts each class: the listed class's count, the per-share rows every class's", () => {
  // META's shape on NVDA's figures: a listed-class row beside the company count. TradingView's
  // META row is Class A (2,187M at 2025-12-31) while its book value per share divides by every
  // class (217,243M / 2,530M = 85.8668).
  const nvda = loadReadyFixture('nvda');
  const statements = nvda.statements;
  assert.ok(statements?.supplementaryRows);
  const company = statements.supplementaryRows['common-shares-outstanding'];
  assert.ok(company);
  const toListed = (value: number | null) => (value === null ? null : Math.round(value * 0.86));
  const listed = {
    ...company,
    id: 'listed-class-shares-outstanding',
    annual: company.annual.map(toListed),
    quarterly: company.quarterly.map(toListed),
  };
  const values = computeFor({
    ...nvda,
    statements: {
      ...statements,
      supplementaryRows: {
        ...statements.supplementaryRows,
        'listed-class-shares-outstanding': listed,
      },
    },
  });
  const latest = columnOf(nvda, 'quarterly', '2027-Q2');
  assert.equal(values.quarterly['total-common-shares-outstanding'][latest], 20_766_420_000);
  assertClose(values.quarterly['book-value-per-share'][latest], 9.48292, 1e-4, 'book value');
  // Current: the latest listed count, not the cover's 24,100M, which would count every class.
  assert.equal(values.current['total-common-shares-outstanding'], 20_766_420_000);
  assertClose(values.current['book-value-per-share'], 9.48292, 1e-4, 'Current book value');
});

test('AAOI price to sales: annual 2021–2025, the quarterly TTM columns and Current (gallery)', () => {
  const values = computeFor(aaoi);
  const annual = ['FY2021', 'FY2022', 'FY2023', 'FY2024', 'FY2025'].map(
    (id) => values.annual['price-to-sales'][columnOf(aaoi, 'annual', id)],
  );
  [0.65, 0.24, 2.84, 6.14, 4.6].forEach((expected, index) =>
    assertFigure(annual[index], expected, `AAOI ${2021 + index} P/S`),
  );
  // Q4 '25 divides TTM revenue by the Q4 count (70.34 M), the annual column by the FY count
  // (60.18 M): the same Dec 2025 close gives 5.38 and 4.60.
  const quarterly = ['2025-Q4', '2026-Q1', '2026-Q2'].map(
    (id) => values.quarterly['price-to-sales'][columnOf(aaoi, 'quarterly', id)],
  );
  assertFigure(quarterly[0], 5.38, "AAOI Q4 '25 P/S");
  assertFigure(quarterly[1], 12.68, "AAOI Q1 '26 P/S");
  assertFigure(quarterly[2], 20.28, "AAOI Q2 '26 P/S");

  // Current at the fixture's settled 105.90 (2026-10-08), at 109.64 (TradingView's latest-close
  // `price_revenue_ttm`) and at 122.54 (the gallery's lagged page price).
  assertClose(values.current['price-to-sales'], 14.4941, 1e-4, 'AAOI Current P/S at 105.90');
  assertClose(
    computeFor(aaoi, lakePrice(109.64)).current['price-to-sales'],
    15.006,
    1e-4,
    'at 109.64',
  );
  assertFigure(computeFor(aaoi, lakePrice(122.54)).current['price-to-sales'], 16.77, 'at 122.54');
});

test('AAOI price to book on period-end shares (content revision 2)', () => {
  const values = computeFor(aaoi);
  assertFigure(
    values.annual['price-to-book'][columnOf(aaoi, 'annual', 'FY2025')],
    3.56,
    'AAOI 2025 P/B',
  );
  assertFigure(
    computeFor(aaoi, lakePrice(122.54)).current['price-to-book'],
    6.2,
    'AAOI Current P/B',
  );
  // `price_book_current` at 105.90.
  assertClose(values.current['price-to-book'], 5.3575, 1e-4, 'AAOI Current P/B at 105.90');
});

test('AAOI table figures against the gallery (TradingView 2026-10-09), FY2025 and Current', () => {
  const values = computeFor(aaoi);
  const fy2025 = columnOf(aaoi, 'annual', 'FY2025');
  const expected: [StatisticsRowId, number, number][] = [
    // Current: the cover's 84,569,237 at 2026-08-03 (TradingView's Current is its own 84.91 M).
    ['total-common-shares-outstanding', 74_998_000, 84_569_237],
    ['return-on-assets', -4.46, -3.68],
    ['return-on-equity', -7.94, -5.45],
    ['operating-margin', -11.98, -12.88],
    ['ebitda-margin', -5.9, -7.41],
    ['net-margin', -8.39, -11.87],
    ['quick-ratio', 1.91, 2.13],
    ['current-ratio', 2.63, 2.78],
    ['inventory-turnover', 2.35, 2.03],
    ['asset-turnover', 0.53, 0.38],
    ['revenue-per-share', 7.57, 7.31],
    ['operating-cash-flow-per-share', -2.9, -1.62],
    ['ebit-per-share', -0.91, -0.83],
    ['ebitda-per-share', -0.45, -0.39],
    ['book-value-per-share', 9.79, 19.77],
    ['tangible-book-value-per-share', 9.74, 19.72],
    ['working-capital-per-share', 5.58, 9.02],
  ];
  for (const [id, fiscalYear, current] of expected) {
    assertFigure(values.annual[id][fy2025], fiscalYear, `AAOI 2025 ${id}`);
    assertFigure(values.current[id], current, `AAOI Current ${id}`);
  }
  // NCAV per share FY reproduces; TradingView's Current −2.82 does not reproduce from any inputs
  // (tv-formulas §9.3), so Current is our definition: the FY formula at the latest quarter.
  assertFigure(values.annual['net-current-asset-value-per-share'][fy2025], 3.22, 'AAOI 2025 NCAV');
  assertFigure(values.current['net-current-asset-value-per-share'], 6.6, 'AAOI Current NCAV');
  // ROIC matches since content revision 4 counts AAOI's convertible notes as long-term debt.
  assertFigure(values.annual['return-on-invested-capital'][fy2025], -5.94, 'AAOI 2025 ROIC');
  // Known source gaps (final-architecture §14.2): SEC's gross profit, capex, debt and cash differ
  // from TradingView's for AAOI. Pinned at our values: gross margin 30.04 (TV 29.96), free cash flow
  // per share −5.87 (TV −6.39).
  assertFigure(values.annual['gross-margin'][fy2025], 30.04, 'AAOI 2025 gross margin');
  assertFigure(values.annual['free-cash-flow-per-share'][fy2025], -5.87, 'AAOI 2025 FCF/share');
  // TradingView's Current cells, rows 2–4; their history is —.
  assert.equal(values.current['free-float'], aaoi.tradingview?.scalars.float_shares_outstanding);
  assert.equal(values.current['number-of-employees'], 4691);
  assert.equal(values.current['number-of-shareholders'], 58);
  assert.ok(values.annual['number-of-employees'].every((value) => value === null));
});

test('a multiple with a non-positive denominator is —, never a negative ratio', () => {
  const values = computeFor(aaoi);
  // AAOI's diluted EPS, operating cash flow and EBITDA are negative from FY2019 and in every
  // quarter the gallery draws (Q4 '23 on); 2016–2017 were profitable.
  const fromYear = columnOf(aaoi, 'annual', 'FY2019');
  const fromQuarter = columnOf(aaoi, 'quarterly', '2023-Q4');
  for (const id of [
    'price-to-earnings',
    'price-to-cash-flow',
    'enterprise-value-to-ebitda',
  ] as const) {
    assert.ok(
      values.annual[id].slice(fromYear).every((value) => value === null),
      `annual ${id}`,
    );
    assert.ok(
      values.quarterly[id].slice(fromQuarter).every((value) => value === null),
      `quarterly ${id}`,
    );
    assert.equal(values.current[id], null, `Current ${id}`);
  }
  // FY2017's P/E prints (TradingView 10.30 on its own EPS).
  assert.notEqual(values.annual['price-to-earnings'][columnOf(aaoi, 'annual', 'FY2017')], null);

  // Negative common equity: book value per share prints signed, price to book is —.
  const negativeEquity = structuredClone(aaoi);
  const commonEquity = negativeEquity.statements?.statements.balance.find(
    (row) => row.id === 'common-equity',
  );
  assert.ok(commonEquity);
  commonEquity.quarterly = commonEquity.quarterly.map((value) => (value === null ? null : -value));
  const negative = computeFor(negativeEquity);
  assert.ok((negative.current['book-value-per-share'] ?? 0) < 0);
  assert.equal(negative.current['price-to-book'], null);
  // Zero revenue: price to sales and the margins are —.
  const noRevenue = structuredClone(aaoi);
  const revenue = noRevenue.statements?.statements.income.find((row) => row.id === 'total-revenue');
  assert.ok(revenue);
  revenue.quarterly = revenue.quarterly.map(() => 0);
  const zero = computeFor(noRevenue);
  assert.equal(zero.current['price-to-sales'], null);
  assert.equal(zero.current['net-margin'], null);
});

test('JPM null discipline: no total debt, no long-term debt split, no COGS → — not 0 or NaN', () => {
  const values = computeFor(jpm);
  for (const id of [
    'debt-to-equity',
    'debt-to-assets',
    'return-on-invested-capital',
    'enterprise-value',
    'enterprise-value-to-ebitda',
    'gross-margin',
    'quick-ratio',
    'total-debt-per-share',
  ] as const) {
    assert.equal(values.current[id], null, `JPM Current ${id}`);
    assert.ok(
      values.annual[id].every((value) => value === null),
      `JPM annual ${id}`,
    );
  }
  // 332.99 / 23.3428: within 1e-3 of TradingView's 14.2651 (Q4 is day-weighted here; JPM reports
  // a quarter-mean Q4 count, a known ≤ 0.07% residual).
  assertClose(values.current['price-to-earnings'], 14.2651, 1e-3, 'JPM Current P/E');
  // Operating cash flow is negative: P/CF is —.
  assert.equal(values.current['price-to-cash-flow'], null);
});

test('the period-end share rows need content revision 2', () => {
  const revisionOneResponse = loadReadyFixture('aaoi-revision-1');
  assert.equal(revisionOneResponse.statements?.contentRevision, undefined);
  const revisionOne = computeFor(revisionOneResponse);
  for (const id of [
    'total-common-shares-outstanding',
    'price-to-book',
    'book-value-per-share',
    'net-current-asset-value-per-share',
    'tangible-book-value-per-share',
    'working-capital-per-share',
  ] as const) {
    assert.ok(
      revisionOne.annual[id].every((value) => value === null),
      id,
    );
    assert.equal(revisionOne.current[id], null, id);
  }
  // Weighted-share rows do not depend on the revision.
  const fy2025 = columnOf(revisionOneResponse, 'annual', 'FY2025');
  assertFigure(revisionOne.annual['price-to-sales'][fy2025], 4.6, 'revision 1 P/S');
});

test('without quarters, Current follows the annual rules at the latest year', () => {
  const annualOnly = structuredClone(aaoi);
  assert.ok(annualOnly.statements);
  annualOnly.statements.periods.quarterly = [];
  for (const rows of Object.values(annualOnly.statements.statements)) {
    for (const row of rows) {
      row.quarterly = [];
      row.quarterlyDerivation = [];
    }
  }
  annualOnly.statements.supplementaryRows = undefined;
  // Without TradingView: its 2026-06-30 quarter would put the SEC lag guard on Current.
  annualOnly.tradingview = null;
  const values = computeFor(annualOnly, lakePrice(34.86));
  // At the FY2025 close, Current equals the FY2025 column.
  assertFigure(values.current['price-to-sales'], 4.6, 'annual-only Current P/S');
  assertFigure(values.current['return-on-assets'], -4.46, 'annual-only Current ROA');
  assert.deepEqual(values.quarterly['price-to-sales'], []);
});

test('every cell of every fixture is a finite number or null', () => {
  for (const name of COMPANY_FIXTURE_NAMES) {
    const response = loadReadyFixture(name);
    for (const price of [undefined, null, lakePrice(0.01)]) {
      const values = computeFor(response, price);
      for (const spec of STATISTICS_ROW_SPECS) {
        const cells = [
          ...values.annual[spec.id],
          ...values.quarterly[spec.id],
          values.current[spec.id],
        ];
        for (const cell of cells) {
          assert.ok(cell === null || Number.isFinite(cell), `${name} ${spec.id}: ${cell}`);
        }
      }
    }
  }
});

test('the forward rows copy context.forward: each column its own value, Current its own', () => {
  const inputs = buildSecStatisticsInputs(aaoi);
  assert.ok(inputs);
  const forwardIds = STATISTICS_ROW_SPECS.filter((spec) => spec.isForwardRatio).map(
    (spec) => spec.id,
  );
  assert.equal(forwardIds.length, 6);
  // Distinct markers: the column's index, offset per mode, and one Current value.
  const forward = Object.fromEntries(
    (['annual', 'quarterly'] as const).map((mode, offset) => [
      mode,
      Object.fromEntries(
        forwardIds.map((id) => [
          id,
          inputs.periods[mode].map((_period, index) => 1000 * (offset + 1) + index),
        ]),
      ),
    ]),
  );
  const context = {
    closes: buildPeriodCloseIndex(aaoi.prices),
    price: resolveLakePrice(aaoi.prices, FIXTURE_NOW_MS),
    guards: buildStatisticsGuards(aaoi, inputs),
    tradingview: aaoi.tradingview,
  };
  const values = computeStatistics(inputs, {
    ...context,
    forward: {
      annual: forward.annual,
      quarterly: forward.quarterly,
      current: Object.fromEntries(forwardIds.map((id) => [id, 7])),
    } as ForwardRatioInputs,
  });
  for (const id of forwardIds) {
    assert.deepEqual(values.annual[id], forward.annual[id], id);
    assert.deepEqual(values.quarterly[id], forward.quarterly[id], id);
    // Current is computed on the latest quarter's frame, yet reads Current's value.
    assert.equal(values.current[id], 7, id);
  }
  // No forward inputs: every forward cell is null, and nothing else moves.
  const without = computeStatistics(inputs, context);
  for (const id of forwardIds) {
    assert.ok([...without.annual[id], ...without.quarterly[id]].every((cell) => cell === null));
    assert.equal(without.current[id], null);
  }
  assert.deepEqual(without.annual['price-to-sales'], values.annual['price-to-sales']);
});
