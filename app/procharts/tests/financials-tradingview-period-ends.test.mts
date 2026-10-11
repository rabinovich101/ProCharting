import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import type { TradingViewHistoryDocument } from '../../../packages/scanner-core/src/financials/document.ts';
import { listTradingViewPeriodEnds } from '../../../packages/scanner-core/src/financials/tradingview-period-ends.ts';
import type { FinancialsReady } from '../types/financials.ts';

const loadTradingView = (name: string): TradingViewHistoryDocument => {
  const response = JSON.parse(
    readFileSync(new URL(`./fixtures/financials/${name}-ready.json`, import.meta.url), 'utf8'),
  ) as FinancialsReady;
  assert.ok(response.tradingview, `${name} has no TradingView document`);
  return response.tradingview;
};

const withPeriods = (
  base: TradingViewHistoryDocument,
  periods: {
    annual: number[];
    quarterly: string[];
    yearEnd: string | null;
    quarterEnd: string | null;
  },
): TradingViewHistoryDocument => ({
  ...base,
  annualPeriods: periods.annual,
  quarterlyPeriods: periods.quarterly,
  scalars: {
    ...base.scalars,
    fiscal_period_end_fy:
      periods.yearEnd === null ? null : Date.parse(`${periods.yearEnd}T00:00:00Z`),
    fiscal_period_end_fq:
      periods.quarterEnd === null ? null : Date.parse(`${periods.quarterEnd}T00:00:00Z`),
  },
});

const tsm = loadTradingView('tsm');

test('TSM (calendar year, a 20-F ADR): every label lands on its quarter or year end', () => {
  const ends = listTradingViewPeriodEnds(tsm);
  assert.equal(ends.annual.length, tsm.annualPeriods.length);
  assert.equal(ends.quarterly.length, tsm.quarterlyPeriods.length);
  assert.deepEqual(
    ends.annual,
    tsm.annualPeriods.map((year) => `${year}-12-31`),
  );
  // 2018-Q3 … 2026-Q2: the newest quarter ends at `fiscal_period_end_fq` (2026-06-30).
  assert.equal(tsm.quarterlyPeriods.at(-1), '2026-Q2');
  assert.equal(ends.quarterly.at(-1), '2026-06-30');
  assert.deepEqual(ends.quarterly.slice(-5), [
    '2025-06-30',
    '2025-09-30',
    '2025-12-31',
    '2026-03-31',
    '2026-06-30',
  ]);
  assert.equal(tsm.quarterlyPeriods[0], '2018-Q3');
  assert.equal(ends.quarterly[0], '2018-09-30');
  assert.ok(ends.quarterly.every((end) => end !== null));
});

test('a January year end (NVDA in TradingView labels) keeps month ends across short months', () => {
  const ends = listTradingViewPeriodEnds(
    withPeriods(tsm, {
      annual: [2023, 2024, 2025],
      quarterly: ['2025-Q3', '2025-Q4', '2026-Q1', '2026-Q2'],
      yearEnd: '2026-01-31',
      quarterEnd: '2026-07-31',
    }),
  );
  assert.deepEqual(ends.annual, ['2024-01-31', '2025-01-31', '2026-01-31']);
  // TradingView's 2025-Q4 is the quarter that closes its 2025 fiscal year (2026-01-31).
  assert.deepEqual(ends.quarterly, ['2025-10-31', '2026-01-31', '2026-04-30', '2026-07-31']);
});

test('a month-end anchor reaches February ends, leap years included', () => {
  const ends = listTradingViewPeriodEnds(
    withPeriods(tsm, {
      annual: [2023, 2024],
      quarterly: ['2024-Q1', '2024-Q2', '2024-Q3', '2024-Q4'],
      yearEnd: '2024-02-29',
      quarterEnd: '2024-11-30',
    }),
  );
  assert.deepEqual(ends.annual, ['2023-02-28', '2024-02-29']);
  assert.deepEqual(ends.quarterly, ['2024-02-29', '2024-05-31', '2024-08-31', '2024-11-30']);
});

test('a mid-month anchor clamps the day instead of jumping to month ends', () => {
  const ends = listTradingViewPeriodEnds(
    withPeriods(tsm, {
      annual: [2024, 2025],
      quarterly: ['2025-Q2', '2025-Q3', '2025-Q4'],
      yearEnd: '2025-09-27',
      quarterEnd: '2025-05-30',
    }),
  );
  assert.deepEqual(ends.annual, ['2024-09-27', '2025-09-27']);
  assert.deepEqual(ends.quarterly, ['2024-11-30', '2025-02-28', '2025-05-30']);
});

test('a gap in the fiscal years steps back by the label difference', () => {
  const ends = listTradingViewPeriodEnds(
    withPeriods(tsm, {
      annual: [2019, 2021, 2022],
      quarterly: [],
      yearEnd: '2022-06-30',
      quarterEnd: null,
    }),
  );
  assert.deepEqual(ends.annual, ['2019-06-30', '2021-06-30', '2022-06-30']);
  assert.deepEqual(ends.quarterly, []);
});

test('a missing anchor or an unplaceable label yields null', () => {
  const noAnchors = listTradingViewPeriodEnds(
    withPeriods(tsm, {
      annual: [2024, 2025],
      quarterly: ['2026-Q1', '2026-Q2'],
      yearEnd: null,
      quarterEnd: null,
    }),
  );
  assert.deepEqual(noAnchors, { annual: [null, null], quarterly: [null, null] });

  const oddLabel = listTradingViewPeriodEnds(
    withPeriods(tsm, {
      annual: [],
      quarterly: ['2026-H1', '2026-Q2'],
      yearEnd: '2025-12-31',
      quarterEnd: '2026-06-30',
    }),
  );
  assert.deepEqual(oddLabel, { annual: [], quarterly: [null, '2026-06-30'] });

  const oddNewest = listTradingViewPeriodEnds(
    withPeriods(tsm, {
      annual: [],
      quarterly: ['2026-Q1', '2026-H1'],
      yearEnd: null,
      quarterEnd: '2026-06-30',
    }),
  );
  assert.deepEqual(oddNewest.quarterly, [null, null]);
});
