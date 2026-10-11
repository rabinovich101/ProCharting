import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildPeriodCloseIndex,
  resolveLakePrice,
} from '../features/financials/lib/statistics/price-closes.ts';
import {
  buildClassEps,
  buildImpliedClassShares,
  computeImpliedShares,
} from '../features/financials/lib/statistics/share-basis.ts';
import { buildStatisticsGuards } from '../features/financials/lib/statistics/statistics-guards.ts';
import { computeStatistics } from '../features/financials/lib/statistics/statistics-engine.ts';
import { buildSecStatisticsInputs } from '../features/financials/lib/statistics/statistics-inputs.ts';
import type { FinancialsReady } from '../types/financials.ts';
import { FIXTURE_NOW_MS, loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

const brk = loadReadyFixture('brk-b');

const columnOf = (response: FinancialsReady, mode: 'annual' | 'quarterly', id: string) => {
  const index = response.statements?.periods[mode].findIndex((period) => period.id === id) ?? -1;
  assert.notEqual(index, -1, `no ${id}`);
  return index;
};

const computeFor = (response: FinancialsReady) => {
  const inputs = buildSecStatisticsInputs(response);
  assert.ok(inputs);
  return computeStatistics(inputs, {
    closes: buildPeriodCloseIndex(response.prices),
    price: resolveLakePrice(response.prices, FIXTURE_NOW_MS),
    guards: buildStatisticsGuards(response, inputs),
    tradingview: response.tradingview,
  });
};

test('BRK.B weighted shares are TradingView net income over its per-class EPS', () => {
  assert.ok(brk.statements && brk.tradingview);
  const shares = buildImpliedClassShares(brk.statements, brk.tradingview);
  const fy2025 = shares.annual[columnOf(brk, 'annual', 'FY2025')];
  const q2 = shares.quarterly[columnOf(brk, 'quarterly', '2026-Q2')];
  assert.ok(fy2025 !== null && q2 !== null);
  assert.equal(Math.round(fy2025 / 1e5) / 10, 2157.3);
  assert.equal(Math.round(q2 / 1e5) / 10, 2154.7);

  const inputs = buildSecStatisticsInputs(brk);
  assert.equal(inputs?.shareBasis, 'tradingview-per-class');
  // No class-equivalent period-end count exists.
  assert.equal(inputs?.periodEndShares, null);
  assert.deepEqual(inputs?.weightedShares, shares);
  assert.deepEqual(inputs?.dilutedEps, buildClassEps(brk.statements, brk.tradingview));
});

test('implied shares need a cent of EPS, non-zero income and matching signs', () => {
  assert.equal(computeImpliedShares(100, 0.005), null);
  assert.equal(computeImpliedShares(0, 1), null);
  assert.equal(computeImpliedShares(-100, 1), null);
  assert.equal(computeImpliedShares(100, -1), null);
  assert.equal(computeImpliedShares(null, 1), null);
  assert.equal(computeImpliedShares(-100, -2), 50);
});

test('the TradingView join follows fiscal labels across a year shift (NVDA-style January year end)', () => {
  // As if BRK's years ended in January: SEC's FY2026 is TradingView's 2025, its 2027-Q2 is
  // TradingView's 2026-Q2. Shift every SEC period one fiscal year later and move the ends to
  // January so `findTradingViewYearShift` reads a shift of 1.
  const shifted = structuredClone(brk);
  assert.ok(shifted.statements && shifted.tradingview);
  for (const period of [
    ...shifted.statements.periods.annual,
    ...shifted.statements.periods.quarterly,
  ]) {
    period.fiscalYear += 1;
    period.id =
      period.fiscalPeriod === 'FY'
        ? `FY${period.fiscalYear}`
        : `${period.fiscalYear}-${period.fiscalPeriod}`;
  }
  const lastYear = shifted.statements.periods.annual.at(-1);
  assert.ok(lastYear);
  lastYear.end = '2026-01-25';
  const original = buildImpliedClassShares(brk.statements!, brk.tradingview!);
  const joined = buildImpliedClassShares(shifted.statements, shifted.tradingview);
  assert.deepEqual(joined.annual, original.annual);
  assert.deepEqual(joined.quarterly, original.quarterly);
});

test('BRK.B P/E uses TradingView per-class EPS; period-end rows are —', () => {
  const values = computeFor(brk);
  // 511.05 (2026-10-08) over TTM per-class EPS 39.7715.
  const pe = values.current['price-to-earnings'];
  assert.ok(pe !== null);
  assert.ok(Math.abs(pe - 511.05 / 39.7715) < 1e-9, String(pe));
  assert.equal(Math.round(pe * 100) / 100, 12.85);
  for (const id of [
    'total-common-shares-outstanding',
    'price-to-book',
    'book-value-per-share',
    'tangible-book-value-per-share',
    'net-current-asset-value-per-share',
    'working-capital-per-share',
  ] as const) {
    assert.equal(values.current[id], null, id);
    assert.ok(
      values.annual[id].every((cell) => cell === null),
      id,
    );
  }
  // Share-free rows are SEC company level.
  assert.notEqual(values.current['return-on-equity'], null);
  assert.notEqual(values.current['net-margin'], null);
});

test('a multi-class issuer without TradingView has no per-class basis: weighted rows are —', () => {
  const values = computeFor({ ...brk, tradingview: null });
  assert.equal(values.current['price-to-earnings'], null);
  assert.equal(values.current['revenue-per-share'], null);
  assert.notEqual(values.current['net-margin'], null);
});

test('GOOGL P/E on TradingView per-class EPS: 351.66 over 19.9053 = 17.67', () => {
  const googl = loadReadyFixture('googl');
  const inputs = buildSecStatisticsInputs(googl);
  assert.equal(inputs?.shareBasis, 'tradingview-per-class');
  const pe = computeFor(googl).current['price-to-earnings'];
  assert.ok(pe !== null);
  assert.equal(Math.round(pe * 100) / 100, 17.67);
  // Class-equivalent weighted shares around 12.2 B.
  const latest = inputs?.weightedShares.quarterly.at(-1);
  assert.ok(typeof latest === 'number' && latest > 12.1e9 && latest < 12.4e9, String(latest));
});
