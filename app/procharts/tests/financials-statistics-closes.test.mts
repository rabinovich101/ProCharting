import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CLOSE_STALE_DAYS,
  buildPeriodCloseIndex,
  resolveLakePrice,
  resolveOverviewPrice,
  toNewYorkDate,
} from '../features/financials/lib/statistics/price-closes.ts';
import type { FinancialsPrices } from '../types/financials.ts';
import {
  FIXTURE_NOW_MS,
  loadPricesFixture,
  loadReadyFixture,
} from './fixtures/financials/financials-fixtures.mts';

const pricesWith = (
  closes: FinancialsPrices['closes'],
  latest: FinancialsPrices['latest'] = null,
) => ({
  symbol: 'TEST',
  closes,
  latest,
});

test('a period end resolves to the last session on or before it (lake closes, 2026-10-09)', () => {
  // AAPL's FY2024 ends Saturday 2024-09-28: Friday's close.
  const aapl = buildPeriodCloseIndex(loadReadyFixture('aapl').prices);
  assert.equal(aapl.get('2024-09-28'), 227.79);
  // NVDA's FY2026 ends Sunday 2026-01-25: Friday 2026-01-23.
  assert.equal(buildPeriodCloseIndex(loadPricesFixture('nvda')).get('2026-01-25'), 187.67);
  // KO's Q1 2026 ends Good Friday 2026-04-03: the market closed, so Thursday's close.
  const ko = loadPricesFixture('ko');
  assert.deepEqual(
    ko.closes.find((entry) => entry.asOf === '2026-04-03'),
    { asOf: '2026-04-03', date: '2026-04-02', close: 76.72 },
  );
  assert.equal(buildPeriodCloseIndex(ko).get('2026-04-03'), 76.72);
});

test('a close up to 7 days before its period end stands for it; 8 days is stale', () => {
  const index = buildPeriodCloseIndex(
    pricesWith([
      { asOf: '2025-12-31', date: '2025-12-24', close: 10 },
      { asOf: '2026-03-31', date: '2026-03-23', close: 11 },
    ]),
  );
  assert.equal(CLOSE_STALE_DAYS, 7);
  assert.equal(index.get('2025-12-31'), 10);
  assert.equal(index.has('2026-03-31'), false);
  // An end the lake has no bar for (before the first session) never had an entry.
  assert.equal(index.has('2013-06-30'), false);
});

test('malformed entries count as missing, and an absent body is an empty index', () => {
  const index = buildPeriodCloseIndex(
    pricesWith([
      { asOf: '2025-12-31', date: '2025-12-31', close: 0 },
      { asOf: '2025-09-30', date: 'yesterday', close: 12 },
      { asOf: '2025-06-30', date: '2025-07-01', close: 12 },
      { asOf: '2025-03-31', date: '2025-03-31', close: Number.NaN },
      { asOf: '2024-12-31', date: '2024-12-31', close: 9 },
    ]),
  );
  assert.deepEqual([...index], [['2024-12-31', 9]]);
  assert.equal(buildPeriodCloseIndex(null).size, 0);
  assert.equal(buildPeriodCloseIndex(undefined).size, 0);
});

test('New York dates follow the zone across both DST changes and midnight', () => {
  assert.equal(toNewYorkDate(Date.UTC(2026, 9, 10, 3, 59)), '2026-10-09');
  assert.equal(toNewYorkDate(Date.UTC(2026, 9, 10, 4, 1)), '2026-10-10');
  // 2026-03-08: EST until 02:00, then EDT.
  assert.equal(toNewYorkDate(Date.UTC(2026, 2, 8, 4, 30)), '2026-03-07');
  assert.equal(toNewYorkDate(Date.UTC(2026, 2, 8, 5, 30)), '2026-03-08');
  // 2026-11-01: EDT until 02:00, then EST.
  assert.equal(toNewYorkDate(Date.UTC(2026, 10, 1, 3, 30)), '2026-10-31');
  assert.equal(toNewYorkDate(Date.UTC(2026, 10, 2, 4, 30)), '2026-11-01');
  assert.equal(toNewYorkDate(Date.UTC(2026, 10, 2, 5, 30)), '2026-11-02');
});

test('the settled latest close is the Current price until it is more than 7 days old', () => {
  const prices = pricesWith([], { date: '2026-10-02', close: 105.9 });
  assert.deepEqual(resolveLakePrice(prices, Date.UTC(2026, 9, 9, 12)), {
    source: 'lake-settled',
    close: 105.9,
    date: '2026-10-02',
  });
  // 23:59 New York on 10-09 is still 7 days after 10-02; one minute past midnight is 8.
  assert.notEqual(resolveLakePrice(prices, Date.UTC(2026, 9, 10, 3, 59)), null);
  assert.equal(resolveLakePrice(prices, Date.UTC(2026, 9, 10, 4, 1)), null);
  assert.equal(resolveLakePrice(pricesWith([], null), FIXTURE_NOW_MS), null);
  assert.equal(resolveLakePrice(null, FIXTURE_NOW_MS), null);
  assert.equal(
    resolveLakePrice(pricesWith([], { date: '2026-10-09', close: -1 }), FIXTURE_NOW_MS),
    null,
  );
  // The fixtures' lagging tails (AAOI and BRK.B settled on 10-08) are inside the window.
  assert.deepEqual(resolveLakePrice(loadReadyFixture('aaoi').prices, FIXTURE_NOW_MS), {
    source: 'lake-settled',
    close: 105.9,
    date: '2026-10-08',
  });
});

test('the Overview falls back to TradingView capture close when the lake has no price', () => {
  const aapl = loadReadyFixture('aapl');
  assert.equal(resolveOverviewPrice(aapl, FIXTURE_NOW_MS)?.source, 'lake-settled');
  const withoutPrices = {
    ...aapl,
    sections: { ...aapl.sections, prices: 'failed' as const },
    prices: null,
  };
  const close = aapl.tradingview?.scalars.close;
  assert.equal(typeof close, 'number');
  assert.deepEqual(resolveOverviewPrice(withoutPrices, FIXTURE_NOW_MS), {
    source: 'tradingview-close',
    close,
    date: null,
  });
  // A document stored before the price scalars existed has no fallback.
  const oldDocument = {
    ...withoutPrices,
    tradingview: aapl.tradingview && {
      ...aapl.tradingview,
      scalars: { ...aapl.tradingview.scalars, close: null },
    },
  };
  assert.equal(resolveOverviewPrice(oldDocument, FIXTURE_NOW_MS), null);
});
