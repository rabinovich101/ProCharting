import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  areConsecutiveQuarters,
  countPeriodDays,
  deriveFourthQuarterShares,
  listTrailingWindows,
  round4,
  sumWindow,
} from '../features/financials/lib/statistics/period-math.ts';
import {
  buildWeightedDilutedShares,
  readSecRowSeries,
} from '../features/financials/lib/statistics/share-basis.ts';
import { findPriorYearIndexes } from '../features/financials/lib/yoy.ts';
import type { FinancialPeriod } from '../features/financials/types.ts';
import { loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

const aaoi = loadReadyFixture('aaoi');
const aapl = loadReadyFixture('aapl');

const quarter = (id: string, start: string, end: string): FinancialPeriod => ({
  id,
  fiscalYear: Number(id.slice(0, 4)),
  fiscalPeriod: id.slice(5) as FinancialPeriod['fiscalPeriod'],
  start,
  end,
  form: '10-Q',
  accession: '',
  filed: '',
});

const indexOf = (periods: readonly FinancialPeriod[], id: string) => {
  const index = periods.findIndex((period) => period.id === id);
  assert.notEqual(index, -1, `no period ${id}`);
  return index;
};

test('trailing windows need four consecutive quarters, 52/53-week seams included', () => {
  assert.ok(aapl.statements);
  const quarters = aapl.statements.periods.quarterly;
  const windows = listTrailingWindows(quarters);
  // AAPL's quarters end on Saturdays (2025-12-27, 2026-03-28): each starts the next day.
  const latest = indexOf(quarters, '2026-Q3');
  assert.deepEqual(windows[latest], [latest - 3, latest - 2, latest - 1, latest]);
  assert.deepEqual(windows.slice(0, 3), [null, null, null]);

  const seam = [
    quarter('2025-Q1', '2024-09-29', '2024-12-28'),
    // A 53rd week moves the boundary by a week: still the next quarter.
    quarter('2025-Q2', '2025-01-04', '2025-03-29'),
    quarter('2025-Q3', '2025-03-30', '2025-06-28'),
    quarter('2025-Q4', '2025-06-29', '2025-09-27'),
  ];
  assert.equal(areConsecutiveQuarters(seam[0], seam[1]), true);
  assert.deepEqual(listTrailingWindows(seam)[3], [0, 1, 2, 3]);

  // A skipped quarter (no 2025-Q2) breaks every window that would span it.
  const gap = [seam[0], seam[2], seam[3], quarter('2026-Q1', '2025-09-28', '2025-12-27')];
  assert.equal(areConsecutiveQuarters(seam[0], seam[2]), false);
  assert.equal(listTrailingWindows(gap)[3], null);
});

test('a TTM sum is null when any quarter in it is missing; the Q4 window sums to the year', () => {
  assert.equal(sumWindow([1, 2, null, 4], [0, 1, 2, 3]), null);
  assert.equal(sumWindow([1, 2, 3, 4], null), null);
  assert.equal(sumWindow([1, 2, 3, 4, 5], [1, 2, 3, 4]), 14);

  assert.ok(aaoi.statements);
  const { periods } = aaoi.statements;
  const revenue = readSecRowSeries(aaoi.statements, 'total-revenue');
  const windows = listTrailingWindows(periods.quarterly);
  const fourthQuarter = indexOf(periods.quarterly, '2025-Q4');
  const fiscalYear = indexOf(periods.annual, 'FY2025');
  assert.equal(sumWindow(revenue.quarterly, windows[fourthQuarter]), revenue.annual[fiscalYear]);
  assert.equal(revenue.annual[fiscalYear], 455_715_000);
});

test('a year-earlier balance is found by fiscal key, never by position', () => {
  assert.ok(aaoi.statements);
  const priors = findPriorYearIndexes(aaoi.statements.periods.quarterly);
  const latest = indexOf(aaoi.statements.periods.quarterly, '2026-Q2');
  assert.equal(priors[latest], indexOf(aaoi.statements.periods.quarterly, '2025-Q2'));
  assert.equal(priors[0], null);
});

test('Q4 diluted shares are the day-weighted remainder of the fiscal year', () => {
  assert.ok(aaoi.statements && aapl.statements);
  const aaoiShares = buildWeightedDilutedShares(aaoi.statements);
  const aaoiQ4 = aaoiShares.quarterly[indexOf(aaoi.statements.periods.quarterly, '2025-Q4')];
  // (60,183,987 × 365 − 50,041,000 × 90 − 56,772,000 × 91 − 63,329,000 × 92) ÷ 92. TradingView's
  // implied Q4 count is 70.33 M; the plain 4 × FY − ΣQ would be 70.59 M.
  assert.ok(aaoiQ4 !== null);
  assert.equal(Math.round(aaoiQ4), 70_336_361);
  assert.equal(Math.round(4 * 60_183_987 - (50_041_000 + 56_772_000 + 63_329_000)), 70_593_948);

  const aaplShares = buildWeightedDilutedShares(aapl.statements);
  assert.equal(
    Math.round(aaplShares.quarterly[indexOf(aapl.statements.periods.quarterly, '2025-Q4')] ?? 0),
    14_863_611_000,
  );
  // Reported quarters pass through unchanged.
  const reported = readSecRowSeries(aapl.statements, 'diluted-shares-outstanding');
  const q1 = indexOf(aapl.statements.periods.quarterly, '2026-Q1');
  assert.equal(aaplShares.quarterly[q1], reported.quarterly[q1]);
});

test('a Q4 count needs all three earlier quarters and days that cover the year', () => {
  const year = { shares: 365, days: 365 };
  const quarters = [
    { shares: 1, days: 90 },
    { shares: 1, days: 91 },
    { shares: 1, days: 92 },
  ];
  assert.equal(deriveFourthQuarterShares(year, quarters.slice(0, 2), 92), null);
  assert.equal(deriveFourthQuarterShares(year, quarters, 80), null);
  // 364 or 366 days still count (a one-day end-date convention).
  assert.notEqual(deriveFourthQuarterShares(year, quarters, 91), null);
  assert.equal(deriveFourthQuarterShares({ shares: 0, days: 365 }, quarters, 92), null);
  assert.equal(countPeriodDays({ start: '2025-10-01', end: '2025-12-31' }), 92);
});

test('round4 rounds half away from zero', () => {
  assert.equal(round4(8.723286640822026), 8.7233);
  assert.equal(round4(-0.65555), -0.6556);
  assert.equal(round4(0.00004), 0);
});
