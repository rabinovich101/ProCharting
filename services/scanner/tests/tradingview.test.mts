import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  FOREIGN_LISTING_COLUMNS,
  FUNDAMENTAL_COLUMNS,
  SYMBOL_CLASSIFICATION_COLUMNS,
  fetchFundamentals,
  SYMBOL_DIRECTORY_COLUMNS,
  normalizeForeignListingsPayload,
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

test('a depositary receipt keeps its fundamentals under its own ticker', () => {
  // ASML from america/scan on 2026-12-10: type dr, keyed by `name` like a stock, so it joins the
  // snapshot row the lake already has and passes the market-cap and index filters.
  const rows = normalizeFundamentalsPayload({
    data: [
      buildRow({
        name: 'ASML',
        type: 'dr',
        description: 'ASML Holding N.V.',
        exchange: 'NASDAQ',
        sector: 'Electronic Technology',
        indexes: [{ proname: 'NASDAQ:NDX' }, { proname: 'NASDAQ:IXIC' }],
        market_cap_basic: 499_177_859_216.751,
      }),
    ],
  });
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.ok(row);
  assert.equal(row.symbol, 'ASML');
  assert.equal(row.sector, 'Electronic Technology');
  assert.equal(row.values.marketCap, 499_177_859_216.751);
  assert.deepEqual(row.indexIds, ['NASDAQ:NDX', 'NASDAQ:IXIC']);
});

test('a duplicate ticker keeps the first listing, and a fund never takes the ticker', () => {
  // The request sorts by market cap descending, so the first row is the larger listing.
  const rows = normalizeFundamentalsPayload({
    data: [
      buildRow({ name: 'DUAL', type: 'fund', description: 'Fund', market_cap_basic: 9 }),
      buildRow({ name: 'DUAL', type: 'dr', description: 'Receipt', market_cap_basic: 5 }),
      buildRow({ name: 'DUAL', type: 'stock', description: 'Stock', market_cap_basic: 1 }),
    ],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.name, 'Receipt');
});

test('the fundamentals request asks for stock and depositary receipts, and checks completeness', async (t) => {
  let sent: Record<string, unknown> = {};
  const respond = (totalCount: number) =>
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init: { body: string }) => {
      sent = JSON.parse(init.body) as Record<string, unknown>;
      return new Response(
        JSON.stringify({ totalCount, data: [buildRow({ name: 'ASML', type: 'dr' })] }),
        { status: 200 },
      );
    });

  respond(1);
  const full = await fetchFundamentals(1_000);
  assert.deepEqual(sent.filter, [{ left: 'type', operation: 'in_range', right: ['stock', 'dr'] }]);
  assert.deepEqual(sent.sort, { sortBy: 'market_cap_basic', sortOrder: 'desc' });
  // 13,531 stock and dr rows on 2026-12-10; the range must stay above the provider's count.
  assert.deepEqual(sent.range, [0, 20_000]);
  assert.equal(full.complete, true);
  assert.deepEqual(
    full.rows.map((row) => row.symbol),
    ['ASML'],
  );

  t.mock.restoreAll();
  respond(2);
  assert.equal((await fetchFundamentals(1_000)).complete, false);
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

test('extended-hours price columns map onto their props', () => {
  // AAPL's values from america/scan at 2026-10-01 14:22Z, regular session: the pre-market columns
  // hold that morning's session and every post-market column is null.
  const [row] = normalizeFundamentalsPayload({
    data: [
      buildRow({
        name: 'AAPL',
        type: 'stock',
        premarket_close: 330,
        premarket_open: 332.68,
        premarket_high: 333.74,
        premarket_low: 330,
        premarket_change_abs: -3.019999999999982,
        premarket_change_from_open_abs: -2.680000000000007,
        premarket_change_from_open: -0.8055789347120377,
        premarket_gap: -0.10209597021199177,
        postmarket_close: null,
        postmarket_open: null,
        postmarket_high: null,
        postmarket_low: null,
        postmarket_change_abs: null,
      }),
    ],
  });
  assert.ok(row);
  assert.deepEqual(
    {
      premarketPrice: row.values.premarketPrice,
      premarketOpen: row.values.premarketOpen,
      premarketHigh: row.values.premarketHigh,
      premarketLow: row.values.premarketLow,
      premarketChange: row.values.premarketChange,
      premarketChangeFromOpen: row.values.premarketChangeFromOpen,
      premarketChangeFromOpenPercent: row.values.premarketChangeFromOpenPercent,
      premarketGapPercent: row.values.premarketGapPercent,
    },
    {
      premarketPrice: 330,
      premarketOpen: 332.68,
      premarketHigh: 333.74,
      premarketLow: 330,
      premarketChange: -3.019999999999982,
      premarketChangeFromOpen: -2.680000000000007,
      premarketChangeFromOpenPercent: -0.8055789347120377,
      premarketGapPercent: -0.10209597021199177,
    },
  );
  // A cleared post-market session must not screen as a price of zero.
  for (const prop of [
    'postmarketPrice',
    'postmarketOpen',
    'postmarketHigh',
    'postmarketLow',
    'postmarketChange',
  ]) {
    assert.ok(!(prop in row.values), `${prop} must be absent while TradingView has no value`);
  }
});

test('each extended-hours column feeds its own prop', () => {
  // Distinct synthetic values, so a swapped pair in the column map fails. The live capture above
  // cannot pin this: AAPL's pre-market close equals its low, and every post-market value was null.
  const expected: Array<readonly [string, string]> = [
    ['premarket_close', 'premarketPrice'],
    ['premarket_open', 'premarketOpen'],
    ['premarket_high', 'premarketHigh'],
    ['premarket_low', 'premarketLow'],
    ['premarket_change', 'premarketChangePercent'],
    ['premarket_change_abs', 'premarketChange'],
    ['premarket_change_from_open', 'premarketChangeFromOpenPercent'],
    ['premarket_change_from_open_abs', 'premarketChangeFromOpen'],
    ['premarket_gap', 'premarketGapPercent'],
    ['premarket_volume', 'premarketVolume'],
    ['postmarket_close', 'postmarketPrice'],
    ['postmarket_open', 'postmarketOpen'],
    ['postmarket_high', 'postmarketHigh'],
    ['postmarket_low', 'postmarketLow'],
    ['postmarket_change', 'postmarketChangePercent'],
    ['postmarket_change_abs', 'postmarketChange'],
    ['postmarket_volume', 'postmarketVolume'],
  ];
  const overrides: Record<string, unknown> = { name: 'TEST', type: 'stock' };
  expected.forEach(([column], index) => {
    overrides[column] = 1_000 + index;
  });
  const [row] = normalizeFundamentalsPayload({ data: [buildRow(overrides)] });
  assert.ok(row);
  assert.deepEqual(
    Object.fromEntries(expected.map(([, prop]) => [prop, row.values[prop]])),
    Object.fromEntries(expected.map(([, prop], index) => [prop, 1_000 + index])),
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

test('the directory asks only for what search renders and ranks, plus fund details', () => {
  // A wider column set would make this a second, drifting copy of the fundamentals snapshot. Price
  // performance (`Perf.*`) is derivable from the lake's daily bars, so it is not asked for here.
  const priceColumns = ['close', 'volume', 'Perf.W', 'Perf.Y'];
  for (const column of ['sector', 'indexes', 'price_earnings_ttm', ...priceColumns]) {
    assert.equal(directoryAt(column), -1, `${column} must not be fetched for the directory`);
  }
  for (const column of ['name', 'description', 'type', 'exchange', 'logoid', 'market_cap_basic']) {
    assert.ok(directoryAt(column) >= 0, `${column} is required`);
  }
  // NAV total return is the one figure no bar series can produce.
  for (const period of ['1M', '3M', 'YTD', '1Y', '3Y', '5Y']) {
    const column = `nav_total_return.${period}`;
    assert.ok(directoryAt(column) >= 0, `${column} is required`);
  }
  // `type = 'fund'` alone cannot tell an ETF from a closed-end fund; TradingView's rule needs both.
  assert.ok(directoryAt('typespecs') >= 0, 'typespecs is required');
  // The join key to a share's listings on other markets.
  assert.ok(directoryAt('isin') >= 0, 'isin is required');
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
        typespecs: ['etf'],
        isin: 'US78462F1030',
        'nav_total_return.1M': 0.2582933452499656,
        'nav_total_return.3M': 5.552904425875289,
        'nav_total_return.YTD': 14.017481078504973,
        'nav_total_return.1Y': 18.51069111545021,
        'nav_total_return.3Y': 87.79540650243472,
        'nav_total_return.5Y': 85.83402014829666,
      }),
      buildDirectoryRow({
        name: 'BRK.B',
        description: 'BERKSHIRE HATHAWAY',
        type: 'dr',
        typespecs: [''],
      }),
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
    typespecs: ['etf'],
    currency: 'USD',
    country: 'United States',
    iconUrl: 'https://s3-symbol-logo.tradingview.com/spdr-s-p-500-etf-trust--big.svg',
    marketCap: 600_000_000_000,
    // Raw floats, as TradingView's scanner sent them for SPY on 2026-09-27; the UI rounds.
    navTotalReturn: {
      '1M': 0.2582933452499656,
      '3M': 5.552904425875289,
      YTD: 14.017481078504973,
      '1Y': 18.51069111545021,
      '3Y': 87.79540650243472,
      '5Y': 85.83402014829666,
    },
    isin: 'US78462F1030',
  });
  assert.equal(rows[1]?.isin, null, 'a row the provider sent no ISIN for');
  assert.equal(rows[1]?.navTotalReturn, null, 'a depositary receipt has no NAV series');
  assert.deepEqual(rows[1]?.typespecs, [], "a depositary receipt's [''] reads as no tokens");
});

test('typespecs keep the subtype tokens and drop what the writer cannot carry', () => {
  // Shapes the America scan sends: an ETF, a closed-end fund, a common stock, a depositary receipt.
  const rows = normalizeSymbolDirectoryPayload({
    data: [
      buildDirectoryRow({ name: 'QQQ', type: 'fund', typespecs: ['etf'] }),
      buildDirectoryRow({ name: 'PDI', type: 'fund', typespecs: ['closedend'] }),
      buildDirectoryRow({ name: 'AAPL', type: 'stock', typespecs: ['common'] }),
      buildDirectoryRow({ name: 'TSM', type: 'dr', typespecs: [''] }),
      // Not sent today; each must still read as a clean list.
      buildDirectoryRow({ name: 'MISSING', type: 'stock' }),
      buildDirectoryRow({ name: 'SCALAR', type: 'fund', typespecs: 'etf' }),
      buildDirectoryRow({
        name: 'MIXED',
        type: 'fund',
        typespecs: [' etf ', '', '  ', 7, null, 'a,b', 'mutual'],
      }),
    ],
  });
  assert.deepEqual(
    rows.map((row) => [row.symbol, row.typespecs]),
    [
      ['QQQ', ['etf']],
      ['PDI', ['closedend']],
      ['AAPL', ['common']],
      ['TSM', []],
      ['MISSING', []],
      ['SCALAR', []],
      // The upsert joins each list with commas, so a token holding one would come back as two.
      ['MIXED', ['etf', 'mutual']],
    ],
  );
});

test('a fund with some blank periods keeps them as nulls', () => {
  // A fund younger than three years has no 3Y or 5Y figure; the periods it has still render.
  const [row] = normalizeSymbolDirectoryPayload({
    data: [
      buildDirectoryRow({
        name: 'YOUNG',
        description: 'A young ETF',
        type: 'fund',
        'nav_total_return.1M': -3.0313992544126496,
        'nav_total_return.3M': 4.5,
        'nav_total_return.YTD': 0,
        'nav_total_return.1Y': 12,
      }),
    ],
  });
  assert.deepEqual(row?.navTotalReturn, {
    '1M': -3.0313992544126496,
    '3M': 4.5,
    YTD: 0,
    '1Y': 12,
    '3Y': null,
    '5Y': null,
  });
});

test('a row with no NAV figure carries null rather than six nulls', () => {
  // Every stock, and funds such as CHIP that TradingView publishes no NAV series for. Null is what
  // hides the details pane's Total toggle, and what keeps the row out of the stored column.
  const rows = normalizeSymbolDirectoryPayload({
    data: [
      buildDirectoryRow({ name: 'AAPL', description: 'Apple Inc.', type: 'stock' }),
      buildDirectoryRow({ name: 'CHIP', description: 'REX AI Chipmaking ETF', type: 'fund' }),
    ],
  });
  assert.deepEqual(
    rows.map((row) => [row.symbol, row.navTotalReturn]),
    [
      ['AAPL', null],
      ['CHIP', null],
    ],
  );
});

test('NAV values go through the same numeric guard as every other provider number', () => {
  const [row] = normalizeSymbolDirectoryPayload({
    data: [
      buildDirectoryRow({
        name: 'ODD',
        description: 'Odd payload',
        type: 'fund',
        'nav_total_return.1M': '12.5',
        'nav_total_return.3M': 'n/a',
        'nav_total_return.YTD': 'Infinity',
        'nav_total_return.1Y': '',
        'nav_total_return.3Y': { value: 1 },
        'nav_total_return.5Y': null,
      }),
    ],
  });
  // A numeric string is a number, as it is for market cap; anything non-finite is blank.
  assert.deepEqual(row?.navTotalReturn, {
    '1M': 12.5,
    '3M': null,
    YTD: null,
    '1Y': null,
    '3Y': null,
    '5Y': null,
  });
  const junk = normalizeSymbolDirectoryPayload({
    data: [
      buildDirectoryRow({
        name: 'JUNK',
        description: 'Nothing usable',
        type: 'fund',
        'nav_total_return.1M': 'n/a',
        'nav_total_return.1Y': 'NaN',
        'nav_total_return.5Y': '-Infinity',
      }),
    ],
  });
  assert.equal(junk[0]?.navTotalReturn, null, 'no usable period means no returns at all');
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

const listingsPayload = (rows: unknown[][], totalCount = rows.length) => ({
  totalCount,
  data: rows.map((fields) => ({ s: 'TEST', d: fields })),
});

test('foreign listings keep the share, its market and whether it is the primary listing', () => {
  assert.deepEqual(FOREIGN_LISTING_COLUMNS, ['isin', 'exchange', 'market', 'country', 'is_primary']);
  const listings = normalizeForeignListingsPayload(
    listingsPayload([
      ['IL0010823792', 'TASE', 'israel', 'Israel', false],
      ['IL0006290147', 'TASE', 'israel', 'Israel', true],
      // The US listing is the row being matched, not a listing to match it to.
      ['IL0010823792', 'NASDAQ', 'america', 'Israel', true],
      // No ISIN, no exchange or no market: nothing to match by or to name.
      [null, 'LSE', 'uk', 'United Kingdom', true],
      ['GB0000000001', '', 'uk', 'United Kingdom', true],
      ['GB0000000002', 'LSE', null, 'United Kingdom', true],
      ['DE0000000001', 'XETR', 'germany', null, null],
    ]),
  );
  assert.deepEqual(listings, [
    { isin: 'IL0010823792', exchange: 'TASE', market: 'israel', country: 'Israel', isPrimary: false },
    { isin: 'IL0006290147', exchange: 'TASE', market: 'israel', country: 'Israel', isPrimary: true },
    { isin: 'DE0000000001', exchange: 'XETR', market: 'germany', country: null, isPrimary: false },
  ]);
});

test('a cut-short or empty listings table is refused, so no share reads as US only by accident', () => {
  const row = ['IL0010823792', 'TASE', 'israel', 'Israel', false];
  assert.throws(() => normalizeForeignListingsPayload(listingsPayload([row], 2)), /incomplete/);
  assert.throws(
    () => normalizeForeignListingsPayload({ data: [{ s: 'TEST', d: row }] }),
    /incomplete/,
    'a payload without its count cannot prove it is whole',
  );
  assert.throws(() => normalizeForeignListingsPayload({ totalCount: 0 }), /unexpected payload/);
  assert.throws(
    () => normalizeForeignListingsPayload(listingsPayload([['US0378331005', 'NASDAQ', 'america', 'United States', true]])),
    /no foreign listings/,
  );
});
