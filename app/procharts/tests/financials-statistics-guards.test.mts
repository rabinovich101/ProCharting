import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildPeriodCloseIndex,
  resolveLakePrice,
} from '../features/financials/lib/statistics/price-closes.ts';
import {
  buildSecLagNote,
  buildSplitWindowNote,
  formatSplitFactor,
  readLatestSecPeriod,
} from '../features/financials/lib/statistics/guard-notes.ts';
import {
  SEC_LAG_DAYS,
  SPLIT_FACTORS,
  buildStatisticsGuards,
  detectSecLag,
  detectSplitWindow,
} from '../features/financials/lib/statistics/statistics-guards.ts';
import {
  STATISTICS_ROW_SPECS,
  computeStatistics,
  type StatisticsValues,
} from '../features/financials/lib/statistics/statistics-engine.ts';
import { buildSecStatisticsInputs } from '../features/financials/lib/statistics/statistics-inputs.ts';
import type { FinancialsReady } from '../types/financials.ts';
import { FIXTURE_NOW_MS, loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

const aaoi = loadReadyFixture('aaoi');

const inputsOf = (response: FinancialsReady) => {
  const inputs = buildSecStatisticsInputs(response);
  assert.ok(inputs);
  return inputs;
};

/** SEC's own (pre-split) diluted EPS for its latest quarter, unrounded. */
const secLatestEps = (response: FinancialsReady): number => {
  const inputs = inputsOf(response);
  const eps = inputs.dilutedEps.quarterly.at(-1);
  assert.ok(typeof eps === 'number');
  return eps;
};

const latestCoverShares = (response: FinancialsReady): number => {
  const cover = response.statements?.sharesOutstanding.at(-1)?.value;
  assert.ok(typeof cover === 'number');
  return cover;
};

/**
 * AAOI as if TradingView had restated it after a split since the latest 10-Q: its company count
 * is `shareRatio` times SEC's cover count, and its EPS for SEC's latest quarter is SEC's times
 * `epsRatio` (`null`: TradingView has no such quarter).
 */
const withTradingViewBasis = (shareRatio: number, epsRatio: number | null, base = aaoi) => {
  const response = structuredClone(base);
  const tradingview = response.tradingview;
  assert.ok(tradingview && response.statements);
  tradingview.scalars.total_shares_outstanding_fundamental = latestCoverShares(base) * shareRatio;
  const label = response.statements.periods.quarterly.at(-1)?.id;
  const index = tradingview.quarterlyPeriods.indexOf(label ?? '');
  assert.notEqual(index, -1);
  const eps = tradingview.quarterly['eps-diluted'];
  assert.ok(eps);
  eps[index] = epsRatio === null ? null : secLatestEps(base) * epsRatio;
  return response;
};

/**
 * The rows each guard blanks or keeps, as literal ids (blueprint § 5.3), never read from the
 * engine's own flags: a wrong flag must fail here, not move the expectation with it.
 */
/** Split window: every price, share and per-share row (rows 1, 5–10 and 26–37). */
const SPLIT_BLANKED_ROW_IDS = [
  'total-common-shares-outstanding',
  'price-to-earnings',
  'price-to-sales',
  'price-to-cash-flow',
  'price-to-book',
  'enterprise-value',
  'enterprise-value-to-ebitda',
  'revenue-per-share',
  'operating-cash-flow-per-share',
  'free-cash-flow-per-share',
  'ebit-per-share',
  'ebitda-per-share',
  'book-value-per-share',
  'total-debt-per-share',
  'cash-per-share',
  'net-current-asset-value-per-share',
  'tangible-book-value-per-share',
  'working-capital-per-share',
  'capex-per-share',
];
/** Figures in another currency than the price: the six price rows (rows 5–10). */
const PRICE_ROW_IDS = [
  'price-to-earnings',
  'price-to-sales',
  'price-to-cash-flow',
  'price-to-book',
  'enterprise-value',
  'enterprise-value-to-ebitda',
];

const computeFor = (response: FinancialsReady) => {
  const inputs = inputsOf(response);
  return computeStatistics(inputs, {
    closes: buildPeriodCloseIndex(response.prices),
    price: resolveLakePrice(response.prices, FIXTURE_NOW_MS),
    guards: buildStatisticsGuards(response, inputs),
    tradingview: response.tradingview,
  });
};

/**
 * The six forward rows: their values need the quote document's context (`forward`), which
 * `computeFor` does not build, so they are blank here whatever the guards decide.
 */
const FORWARD_ROW_IDS = [
  'price-to-sales-forward',
  'price-to-earnings-forward',
  'price-to-book-forward',
  'enterprise-value-to-ebitda-forward',
  'enterprise-value-to-ebit-forward',
  'enterprise-value-to-revenue-forward',
];

/** The rows with no value in any column, Annual, Quarterly and Current, in table order. */
const listBlankRowIds = (values: StatisticsValues) =>
  STATISTICS_ROW_SPECS.filter(
    (spec) =>
      !FORWARD_ROW_IDS.includes(spec.id) &&
      [...values.annual[spec.id], ...values.quarterly[spec.id], values.current[spec.id]].every(
        (cell) => cell === null,
      ),
  ).map((spec) => spec.id);

test('MNST split 2-for-1 on 2026-08-11, after its Q2 10-Q: the window opens on the real data', () => {
  const mnst = loadReadyFixture('mnst');
  // TradingView 1,959,050,000 against SEC's last cover count 979,525,882: r = 2.00000.
  assert.equal(mnst.tradingview?.scalars.total_shares_outstanding_fundamental, 1_959_050_000);
  assert.ok(Math.abs(1_959_050_000 / latestCoverShares(mnst) - 2) < 1e-4);
  const inputs = inputsOf(mnst);
  assert.deepEqual(detectSplitWindow(mnst, inputs), { factor: 2 });
  // TradingView's Q2 2026 EPS is on the new basis, SEC's on the old: q ≈ 0.5.
  const tradingViewEps = mnst.tradingview?.quarterly['eps-diluted']?.at(-1);
  assert.ok(typeof tradingViewEps === 'number');
  assert.ok(Math.abs(tradingViewEps / secLatestEps(mnst) - 0.5) < 0.02);
  // Every price, share and per-share row is blank in every column, and only those.
  assert.deepEqual(listBlankRowIds(computeFor(mnst)), SPLIT_BLANKED_ROW_IDS);
});

test('a split window blanks every price, share and per-share cell in every column', () => {
  const split = withTradingViewBasis(2, 0.5);
  const inputs = inputsOf(split);
  assert.deepEqual(detectSplitWindow(split, inputs), { factor: 2 });

  const values = computeFor(split);
  assert.deepEqual(listBlankRowIds(values), SPLIT_BLANKED_ROW_IDS);
  // Share-free rows stay.
  assert.notEqual(values.current['net-margin'], null);
  assert.notEqual(values.current['return-on-assets'], null);
  assert.notEqual(values.current['current-ratio'], null);
  assert.notEqual(values.current['free-float'], null);
});

test('issuance is not a split: the same-quarter EPS ratio near 1 closes the window', () => {
  // AAOI itself: TradingView 84,906,300 against SEC's cover 84,569,237 (r ≈ 1.004).
  assert.equal(detectSplitWindow(aaoi, inputsOf(aaoi)), null);
  // A 50% ATM issuance: the count moves by 3/2, but the EPS bases agree.
  const issuance = withTradingViewBasis(1.5, 1);
  assert.equal(detectSplitWindow(issuance, inputsOf(issuance)), null);
});

test('without TradingView EPS for the quarter, a factor-sized move stays an open window', () => {
  const missing = withTradingViewBasis(2, null);
  assert.deepEqual(detectSplitWindow(missing, inputsOf(missing)), { factor: 2 });
  const reverse = withTradingViewBasis(1 / 10, 10);
  assert.deepEqual(detectSplitWindow(reverse, inputsOf(reverse)), { factor: 1 / 10 });
});

test('the split check skips multi-class issuers and answers without TradingView', () => {
  const brk = structuredClone(loadReadyFixture('brk-b'));
  assert.ok(brk.tradingview && brk.statements);
  // The normalizer stores no cover count for a multi-class issuer; give it one a split away.
  brk.statements.sharesOutstanding = [{ end: '2026-07-20', value: 704_020_000 }];
  brk.tradingview.scalars.total_shares_outstanding_fundamental = 1_408_040_000;
  assert.equal(detectSplitWindow(brk, inputsOf(brk)), null);
  const noTradingView = { ...withTradingViewBasis(2, 0.5), tradingview: null };
  assert.equal(detectSplitWindow(noTradingView, inputsOf(noTradingView)), null);
});

test('KO: SEC a quarter behind TradingView (its latest SEC quarter ends 2026-04-03)', () => {
  assert.deepEqual(detectSecLag(loadReadyFixture('ko')), { secQuarterId: '2026-Q1', lagDays: 88 });
});

test("SEC a quarter behind TradingView changes no value: Current keeps SEC's latest quarter", () => {
  const behind = structuredClone(aaoi);
  assert.ok(behind.tradingview);
  // SEC's latest quarter ends 2026-06-30; TradingView already has 2026-09-27.
  behind.tradingview.scalars.fiscal_period_end_fq = Date.UTC(2026, 8, 27);
  assert.deepEqual(detectSecLag(behind), { secQuarterId: '2026-Q2', lagDays: 89 });

  // The lag is a note (statistics-view-model), never a blank: every cell, Current included, is
  // what the same answer computes without it.
  const values = computeFor(behind);
  assert.deepEqual(values, computeFor(aaoi));
  assert.notEqual(values.current['price-to-sales'], null);
  assert.notEqual(values.current['total-common-shares-outstanding'], null);
  assert.equal(values.current['return-on-assets'], values.quarterly['return-on-assets'].at(-1));
});

test('a matched quarter (month-end normalisation) is no lag, and no TradingView means no check', () => {
  assert.equal(SEC_LAG_DAYS, 45);
  // AAPL: SEC 2026-06-27, TradingView 2026-06-30 (3 days); NVDA: 2026-07-26 against 2026-07-31.
  const aapl = loadReadyFixture('aapl');
  assert.equal(detectSecLag(aapl), null);
  assert.equal(detectSecLag(loadReadyFixture('nvda')), null);
  assert.equal(detectSecLag(aaoi), null);
  const behind = structuredClone(aaoi);
  assert.ok(behind.tradingview);
  behind.tradingview.scalars.fiscal_period_end_fq = Date.UTC(2026, 8, 27);
  assert.equal(detectSecLag({ ...behind, tradingview: null }), null);
});

test('figures in another currency leave the price rows blank', () => {
  const euro = structuredClone(aaoi);
  assert.ok(euro.statements);
  euro.statements.currency = 'EUR';
  assert.equal(buildStatisticsGuards(euro, inputsOf(euro)).isPriceCurrencyAllowed, false);
  const values = computeFor(euro);
  assert.deepEqual(listBlankRowIds(values), PRICE_ROW_IDS);
  assert.notEqual(values.current['revenue-per-share'], null);
});

test('every split factor prints as a whole-number ratio', () => {
  assert.deepEqual(SPLIT_FACTORS.map(formatSplitFactor), [
    '3-for-2',
    '2-for-1',
    '3-for-1',
    '4-for-1',
    '5-for-1',
    '6-for-1',
    '7-for-1',
    '8-for-1',
    '10-for-1',
    '15-for-1',
    '20-for-1',
    '1-for-2',
    '1-for-3',
    '1-for-4',
    '1-for-5',
    '1-for-6',
    '1-for-8',
    '1-for-10',
    '1-for-12',
    '1-for-15',
    '1-for-20',
    '1-for-25',
    '1-for-30',
    '1-for-40',
    '1-for-50',
    '1-for-100',
  ]);
});

test("the notes name the period Current is computed from: a quarter, or a filer's fiscal year", () => {
  const ko = inputsOf(loadReadyFixture('ko'));
  assert.deepEqual(readLatestSecPeriod(ko), { label: "Q1 '26", noun: 'quarter' });
  assert.equal(
    buildSecLagNote({ label: "Q1 '26", noun: 'quarter' }),
    "Current uses Q1 '26, the latest quarter in SEC filings.",
  );
  assert.deepEqual(readLatestSecPeriod({ ...ko, periods: { ...ko.periods, quarterly: [] } }), {
    label: '2025',
    noun: 'fiscal year',
  });
  assert.equal(readLatestSecPeriod({ ...ko, periods: { annual: [], quarterly: [] } }), null);
  // NVDA's SEC 2027-Q2 and FY2026 by TradingView's labels, as its period columns print them.
  const nvda = inputsOf(loadReadyFixture('nvda'));
  assert.deepEqual(readLatestSecPeriod(nvda), { label: "Q2 '26", noun: 'quarter' });
  assert.deepEqual(readLatestSecPeriod({ ...nvda, periods: { ...nvda.periods, quarterly: [] } }), {
    label: '2025',
    noun: 'fiscal year',
  });
  assert.equal(
    buildSplitWindowNote(1 / 10, { label: '2025', noun: 'fiscal year' }),
    'SEC filings through 2025 predate a 1-for-10 split. Share-based figures show — until the next filing.',
  );
});
