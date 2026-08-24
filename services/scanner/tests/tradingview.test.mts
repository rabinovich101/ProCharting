import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FUNDAMENTAL_COLUMNS, normalizeFundamentalsPayload } from '../src/tradingview.ts';

const at = (column: string) => FUNDAMENTAL_COLUMNS.indexOf(column as never);

const buildRow = (overrides: Record<string, unknown>) => {
  const fields = new Array<unknown>(FUNDAMENTAL_COLUMNS.length).fill(null);
  for (const [column, value] of Object.entries(overrides)) {
    const index = at(column);
    if (index >= 0) fields[index] = value;
  }
  return { s: 'NASDAQ:TEST', d: fields };
};

test('the fetched column set asks for nothing the snapshot already owns', () => {
  // Requesting price, volume, performance or technical columns here would create a second answer to
  // a question the local snapshot already answers, and the two would drift within the hour.
  for (const column of ['close', 'volume', 'change', 'SMA50', 'RSI', 'ATR', 'Perf.W', 'Value.Traded']) {
    assert.equal(at(column), -1, `${column} must not be fetched from the provider`);
  }
  for (const column of ['market_cap_basic', 'sector', 'indexes', 'price_earnings_ttm']) {
    assert.ok(at(column) >= 0, `${column} is required`);
  }
});

test('a stock row maps onto the props the app reads', () => {
  const rows = normalizeFundamentalsPayload({
    data: [
      buildRow({
        name: 'aapl',
        type: 'stock',
        description: 'Apple Inc.',
        exchange: 'NASDAQ',
        currency: 'USD',
        sector: 'Electronic Technology',
        industry: 'Telecommunications Equipment',
        country: 'United States',
        logoid: 'apple',
        indexes: [{ proname: 'SP:SPX' }, { proname: 'NASDAQ:NDX' }, { proname: 'NOT:AREALINDEX' }],
        market_cap_basic: 4_500_000_000_000,
        price_earnings_ttm: 35.4,
        earnings_release_next_date: 1_800_000_000,
      }),
    ],
  });
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.ok(row);
  assert.equal(row.symbol, 'AAPL');
  assert.equal(row.name, 'Apple Inc.');
  assert.equal(row.market, 'NASDAQ');
  assert.equal(row.sector, 'Electronic Technology');
  assert.equal(row.values.marketCap, 4_500_000_000_000);
  assert.equal(row.values.peRatio, 35.4);
  assert.equal(row.iconUrl, 'https://s3-symbol-logo.tradingview.com/apple--big.svg');
  // Unknown index ids are dropped rather than stored, so a retired index cannot resurrect a filter.
  assert.deepEqual(row.indexIds, ['SP:SPX', 'NASDAQ:NDX']);
  // Second-resolution dates are promoted to milliseconds.
  assert.equal(row.earningsNextDate, 1_800_000_000_000);
});

test('non-stock instruments and malformed tickers are skipped', () => {
  const rows = normalizeFundamentalsPayload({
    data: [
      buildRow({ name: 'SPY', type: 'fund', description: 'S&P 500 ETF' }),
      buildRow({ name: 'not a ticker', type: 'stock' }),
      buildRow({ name: 'MSFT', type: 'stock', description: 'Microsoft' }),
    ],
  });
  assert.deepEqual(
    rows.map((row) => row.symbol),
    ['MSFT'],
  );
});

test('the first row wins a duplicate ticker', () => {
  const rows = normalizeFundamentalsPayload({
    data: [
      buildRow({ name: 'DUP', type: 'stock', description: 'First', market_cap_basic: 1 }),
      buildRow({ name: 'DUP', type: 'stock', description: 'Second', market_cap_basic: 2 }),
    ],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.name, 'First');
});

test('an unusable payload throws instead of emptying the snapshot', () => {
  // The worker records the failure and leaves the previous rows serving. Returning an empty array
  // here would instead blank every classification and valuation filter.
  assert.throws(() => normalizeFundamentalsPayload({}), /unexpected payload/);
  assert.throws(() => normalizeFundamentalsPayload({ data: [] }), /no stock rows/);
  assert.throws(
    () => normalizeFundamentalsPayload({ data: [buildRow({ name: 'ETF', type: 'fund' })] }),
    /no stock rows/,
  );
});

test('a missing numeric is absent rather than zero', () => {
  const [row] = normalizeFundamentalsPayload({
    data: [buildRow({ name: 'NEW', type: 'stock', market_cap_basic: 100 })],
  });
  assert.ok(row);
  assert.equal(row.values.marketCap, 100);
  // A company with no reported P/E must not screen as the cheapest stock in the market.
  assert.ok(!('peRatio' in row.values));
  assert.equal(row.earningsNextDate, null);
});
