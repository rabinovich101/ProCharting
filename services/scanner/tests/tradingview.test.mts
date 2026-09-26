import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  FUNDAMENTAL_COLUMNS,
  SYMBOL_CLASSIFICATION_COLUMNS,
  SYMBOL_DIRECTORY_COLUMNS,
  normalizeFundamentalsPayload,
  normalizeSymbolClassificationPayload,
  normalizeSymbolDirectoryPayload,
} from '../src/tradingview.ts';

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

test('per-share, yield, float and cash-flow columns map onto their props', () => {
  // AAPL's values from america/scan on 2026-09-25.
  const [row] = normalizeFundamentalsPayload({
    data: [
      buildRow({
        name: 'AAPL',
        type: 'stock',
        earnings_yield: 2.5576,
        book_value_per_share_fq: 7.35987,
        revenue_per_share_ttm: 31.725,
        free_cash_flow_per_share_ttm: 9.2889,
        float_shares_percent_current: 99.8811,
        cash_f_operating_activities_ttm: 146_720_000_000,
        cash_f_investing_activities_ttm: -21_400_000_000,
        cash_f_financing_activities_ttm: -122_050_000_000,
        free_cash_flow_ttm: 136_683_000_000,
        neg_capital_expenditures_ttm: 10_040_000_000,
      }),
    ],
  });
  assert.ok(row);
  assert.deepEqual(
    {
      earningsYield: row.values.earningsYield,
      bookValuePerShare: row.values.bookValuePerShare,
      revenuePerShare: row.values.revenuePerShare,
      freeCashFlowPerShare: row.values.freeCashFlowPerShare,
      floatSharesPercent: row.values.floatSharesPercent,
      operatingCashFlow: row.values.operatingCashFlow,
      investingCashFlow: row.values.investingCashFlow,
      financingCashFlow: row.values.financingCashFlow,
      freeCashFlow: row.values.freeCashFlow,
      capitalExpenditures: row.values.capitalExpenditures,
    },
    {
      earningsYield: 2.5576,
      bookValuePerShare: 7.35987,
      revenuePerShare: 31.725,
      freeCashFlowPerShare: 9.2889,
      floatSharesPercent: 99.8811,
      operatingCashFlow: 146_720_000_000,
      investingCashFlow: -21_400_000_000,
      financingCashFlow: -122_050_000_000,
      freeCashFlow: 136_683_000_000,
      capitalExpenditures: 10_040_000_000,
    },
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

// --- Symbol directory ---------------------------------------------------------------------------

const directoryAt = (column: string) => SYMBOL_DIRECTORY_COLUMNS.indexOf(column as never);

const buildDirectoryRow = (overrides: Record<string, unknown>) => {
  const fields = new Array<unknown>(SYMBOL_DIRECTORY_COLUMNS.length).fill(null);
  for (const [column, value] of Object.entries(overrides)) {
    const index = directoryAt(column);
    if (index >= 0) fields[index] = value;
  }
  return { s: 'NASDAQ:TEST', d: fields };
};

test('the directory asks only for what search renders and ranks', () => {
  // A wider column set would make this a second, drifting copy of the fundamentals snapshot.
  for (const column of ['sector', 'indexes', 'price_earnings_ttm', 'close', 'volume']) {
    assert.equal(directoryAt(column), -1, `${column} must not be fetched for the directory`);
  }
  for (const column of ['name', 'description', 'type', 'exchange', 'logoid', 'market_cap_basic']) {
    assert.ok(directoryAt(column) >= 0, `${column} is required`);
  }
});

test('the directory carries funds, which is why it is not the fundamentals snapshot', () => {
  const rows = normalizeSymbolDirectoryPayload({
    data: [
      buildDirectoryRow({
        name: 'SPY',
        description: 'SPDR S&P 500 ETF TRUST',
        type: 'fund',
        exchange: 'AMEX',
        currency: 'USD',
        country: 'United States',
        logoid: 'spdr-s-p-500-etf-trust',
        market_cap_basic: 600_000_000_000,
      }),
      buildDirectoryRow({ name: 'BRK.B', description: 'BERKSHIRE HATHAWAY', type: 'dr' }),
      buildDirectoryRow({ name: 'IDX', description: 'An index', type: 'index' }),
      buildDirectoryRow({ name: 'BAD/SYMBOL', description: 'Rejected', type: 'stock' }),
    ],
  });

  assert.deepEqual(
    rows.map((row) => row.symbol),
    ['SPY', 'BRK.B'],
    'funds and depositary receipts are in; indices and unroutable symbols are out',
  );
  assert.deepEqual(rows[0], {
    symbol: 'SPY',
    name: 'SPDR S&P 500 ETF TRUST',
    exchange: 'AMEX',
    instrumentType: 'fund',
    currency: 'USD',
    country: 'United States',
    iconUrl: 'https://s3-symbol-logo.tradingview.com/spdr-s-p-500-etf-trust--big.svg',
    marketCap: 600_000_000_000,
  });
});

test('a duplicated ticker keeps its most prominent listing', () => {
  // The provider sorts by market cap, so the first row for a ticker is the one to keep.
  const rows = normalizeSymbolDirectoryPayload({
    data: [
      buildDirectoryRow({ name: 'X', description: 'United States Steel', type: 'stock', market_cap_basic: 9 }),
      buildDirectoryRow({ name: 'X', description: 'Something smaller', type: 'stock', market_cap_basic: 1 }),
    ],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.name, 'United States Steel');
});

test('a suspicious logo id is dropped rather than rendered', () => {
  const [row] = normalizeSymbolDirectoryPayload({
    data: [buildDirectoryRow({ name: 'EVIL', description: 'Evil Corp', type: 'stock', logoid: '../../etc' })],
  });
  assert.ok(row);
  assert.equal(row.iconUrl, null);
  assert.equal(row.currency, 'USD', 'a missing currency falls back rather than emptying');
  assert.equal(row.marketCap, null);
});

test('an empty directory refresh throws so the previous snapshot keeps serving', () => {
  assert.throws(() => normalizeSymbolDirectoryPayload({}), /unexpected payload/);
  assert.throws(() => normalizeSymbolDirectoryPayload({ data: [] }), /no rows/);
});

//
// Classification pass
//

const classificationAt = (column: string) =>
  SYMBOL_CLASSIFICATION_COLUMNS.indexOf(column as never);

const buildClassificationRow = (overrides: Record<string, unknown>) => {
  const fields = new Array<unknown>(SYMBOL_CLASSIFICATION_COLUMNS.length).fill(null);
  for (const [column, value] of Object.entries(overrides)) {
    const index = classificationAt(column);
    if (index >= 0) fields[index] = value;
  }
  return { s: `NASDAQ:${String(overrides.name ?? 'TEST')}`, d: fields };
};

test('the classification pass asks only for the join key and the two fields it writes', () => {
  // Anything else here would be a second copy of the directory's identity columns on a different
  // cadence -- two answers to "what is this instrument called", drifting by up to two days.
  for (const column of ['description', 'exchange', 'currency', 'logoid', 'market_cap_basic']) {
    assert.equal(classificationAt(column), -1, `${column} must not be fetched by this pass`);
  }
  assert.deepEqual([...SYMBOL_CLASSIFICATION_COLUMNS], ['name', 'type', 'sector', 'industry']);
});

test('classification keeps the provider title case verbatim', () => {
  // The details pane is specified to read character for character like tradingview.com, so any
  // normalisation here -- lowercasing, title-casing, trimming punctuation -- is a visible bug.
  const rows = normalizeSymbolClassificationPayload({
    data: [
      buildClassificationRow({
        name: 'aaoi',
        type: 'stock',
        sector: 'Electronic Technology',
        industry: 'Semiconductors',
      }),
    ],
  });
  assert.deepEqual(rows, [
    { symbol: 'AAOI', sector: 'Electronic Technology', industry: 'Semiconductors' },
  ]);
});

test('classification covers funds, which the fundamentals snapshot excludes', () => {
  // `scanner_fundamentals` filters `type = 'stock'`, so SPY and QQQ have no row there at all. The
  // directory carries them, which is the whole reason classification lives on the directory.
  const rows = normalizeSymbolClassificationPayload({
    data: [
      buildClassificationRow({
        name: 'SPY',
        type: 'fund',
        sector: 'Miscellaneous',
        industry: 'Investment Trusts/Mutual Funds',
      }),
      buildClassificationRow({ name: 'BABA', type: 'dr', sector: 'Retail Trade', industry: 'Internet Retail' }),
    ],
  });
  assert.deepEqual(rows.map((row) => row.symbol), ['SPY', 'BABA']);
});

test('a row with neither field is dropped rather than written', () => {
  // Writing it would move `classification_fetched_at` forward on a symbol that still has nothing to
  // show, which is indistinguishable from a successful classification when reading freshness.
  const rows = normalizeSymbolClassificationPayload({
    data: [
      buildClassificationRow({ name: 'AAOI', type: 'stock', sector: 'Electronic Technology' }),
      buildClassificationRow({ name: 'EMPTY', type: 'stock', sector: '', industry: '' }),
      buildClassificationRow({ name: 'NULLS', type: 'stock' }),
    ],
  });
  assert.deepEqual(rows, [{ symbol: 'AAOI', sector: 'Electronic Technology', industry: null }]);
});

test('classification applies the same instrument-class and ticker guards as the directory', () => {
  const rows = normalizeSymbolClassificationPayload({
    data: [
      buildClassificationRow({ name: 'AAOI', type: 'stock', sector: 'Electronic Technology' }),
      // Not a directory instrument class: it can never join to a directory row.
      buildClassificationRow({ name: 'ESH2026', type: 'futures', sector: 'Finance' }),
      // Not a storable ticker shape.
      buildClassificationRow({ name: 'BAD TICKER!', type: 'stock', sector: 'Finance' }),
    ],
  });
  assert.deepEqual(rows.map((row) => row.symbol), ['AAOI']);
});

test('a duplicated ticker keeps its first row, matching the directory tiebreak', () => {
  // The provider sorts by market cap, so first-row-wins keeps the most prominent listing -- the same
  // one `normalizeSymbolDirectoryPayload` kept, so the two always agree on which row a ticker means.
  const rows = normalizeSymbolClassificationPayload({
    data: [
      buildClassificationRow({ name: 'SAP', type: 'dr', sector: 'Technology Services', industry: 'Packaged Software' }),
      buildClassificationRow({ name: 'SAP', type: 'stock', sector: 'Consumer Non-Durables', industry: 'Food: Meat/Fish/Dairy' }),
    ],
  });
  assert.deepEqual(rows, [
    { symbol: 'SAP', sector: 'Technology Services', industry: 'Packaged Software' },
  ]);
});

test('an empty classification payload is an error, not an empty write', () => {
  // Treating it as success would advance every freshness timestamp while writing nothing.
  assert.throws(() => normalizeSymbolClassificationPayload({ data: [] }), /returned no rows/);
  assert.throws(() => normalizeSymbolClassificationPayload({}), /unexpected payload/);
});
