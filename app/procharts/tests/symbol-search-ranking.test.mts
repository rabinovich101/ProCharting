import assert from 'node:assert/strict';

import {
  SYMBOL_MATCH_TIER,
  hasExactNonEquityMatch,
  parseSymbolSearchQuery,
  rankSymbolOptions,
  scoreSymbolOption,
} from '../features/chart/lib/symbol-search-ranking.ts';
import type { SymbolSearchCategory, SymbolSearchOption } from '../features/chart/types/market.ts';

/** Mirrors `stripExchangePrefix` for the prefixes these fixtures use. */
const getPublicTicker = (symbol: string) =>
  symbol.replace(/^(STOCK|INDEX|BYBIT|BINANCE_FUTURES):/, '');

const stock = (
  ticker: string,
  name: string,
  popularity: number,
  exchange = 'NASDAQ',
): SymbolSearchOption => ({
  symbol: `STOCK:${ticker}`,
  base: ticker,
  quote: '',
  name,
  exchange,
  tags: ['stocks', 'equity'],
  categories: ['stocks'],
  color: '#fff',
  popularity,
});

const crypto = (pair: string, base: string, name: string, popularity = 0): SymbolSearchOption => ({
  symbol: pair,
  base,
  quote: 'USDT',
  name,
  exchange: 'Binance',
  tags: ['crypto', 'spot'],
  categories: ['crypto'],
  color: '#fff',
  popularity,
});

const perpetual = (pair: string, base: string): SymbolSearchOption => ({
  symbol: `BINANCE_FUTURES:${pair}`,
  base,
  quote: 'USDT',
  name: `${base} / USDT Perpetual`,
  exchange: 'Binance Futures',
  tags: ['futures', 'crypto', 'usdt'],
  categories: ['futures', 'crypto'],
  color: '#fff',
});

const rank = (
  options: readonly SymbolSearchOption[],
  query: string,
  category: SymbolSearchCategory = 'all',
  limit?: number,
) => rankSymbolOptions(options, { category, query, limit, getPublicTicker });

const symbolsOf = (options: readonly SymbolSearchOption[], query: string, limit?: number) =>
  rank(options, query, 'all', limit).options.map((option) => getPublicTicker(option.symbol));

// --- The regression this module exists for -----------------------------------------------------
// The previous scorer put a company-name prefix (5) above a ticker prefix (20), so `aa` ranked
// "Aardvark Holdings" ahead of both AA and AAPL.
{
  const catalog = [
    stock('AARD', 'Aardvark Holdings Inc.', 1_000_000_000),
    stock('AAPL', 'Apple Inc.', 3_500_000_000_000),
    stock('AA', 'Alcoa Corporation', 10_000_000_000, 'NYSE'),
  ];

  assert.deepEqual(symbolsOf(catalog, 'aa'), ['AA', 'AAPL', 'AARD']);
  assert.equal(
    scoreSymbolOption(catalog[2]!, 'all', parseSymbolSearchQuery('aa'), getPublicTicker),
    SYMBOL_MATCH_TIER.exactTicker,
  );
  assert.equal(
    scoreSymbolOption(catalog[1]!, 'all', parseSymbolSearchQuery('aa'), getPublicTicker),
    SYMBOL_MATCH_TIER.tickerPrefix,
  );
  assert.equal(
    scoreSymbolOption(catalog[0]!, 'all', parseSymbolSearchQuery('aa'), getPublicTicker),
    SYMBOL_MATCH_TIER.tickerPrefix,
  );
}

// --- Company-name search -----------------------------------------------------------------------
{
  const catalog = [
    stock('APLE', 'Apple Hospitality REIT, Inc.', 3_000_000_000, 'NYSE'),
    stock('AAPL', 'Apple Inc.', 3_500_000_000_000),
  ];

  assert.deepEqual(symbolsOf(catalog, 'apple'), ['AAPL', 'APLE']);
  // The full legal name is an exact-name hit for one row and matches nothing else.
  assert.deepEqual(symbolsOf(catalog, 'apple hospitality reit, inc.'), ['APLE']);
}

// --- Popularity breaks ties inside a tier ------------------------------------------------------
{
  const catalog = [
    stock('TSLX', 'Sixth Street Specialty Lending, Inc.', 1_000_000_000, 'NYSE'),
    stock('TSLA', 'Tesla, Inc.', 1_200_000_000_000),
  ];

  assert.deepEqual(symbolsOf(catalog, 'tsl'), ['TSLA', 'TSLX']);
}

// --- Shorter ticker wins when popularity is equal ----------------------------------------------
{
  const catalog = [stock('METAL', 'Metal Sky Star', 0), stock('META', 'Meta Platforms, Inc.', 0)];

  assert.deepEqual(symbolsOf(catalog, 'met'), ['META', 'METAL']);
}

// --- Name acronyms -----------------------------------------------------------------------------
{
  const catalog = [
    stock('PGR', 'The Progressive Corporation', 100_000_000_000, 'NYSE'),
    stock('PG', 'The Procter & Gamble Company', 350_000_000_000, 'NYSE'),
  ];

  // Both are ticker prefixes of `pg`, so market cap decides.
  assert.deepEqual(symbolsOf(catalog, 'pg'), ['PG', 'PGR']);

  const ibm = stock('XYZ', 'International Business Machines Corporation', 1);
  assert.equal(
    scoreSymbolOption(ibm, 'all', parseSymbolSearchQuery('ibm'), getPublicTicker),
    SYMBOL_MATCH_TIER.nameAcronym,
  );
  // A single character must not fire the acronym tier — it would match nearly every company.
  assert.equal(
    scoreSymbolOption(ibm, 'all', parseSymbolSearchQuery('i'), getPublicTicker),
    SYMBOL_MATCH_TIER.namePrefix,
  );
}

// --- `EXCHANGE:TICKER` queries -----------------------------------------------------------------
{
  const catalog = [
    stock('AAPL', 'Apple Inc. (Mexico)', 0, 'BMV'),
    stock('AAPL2', 'Apple Inc.', 3_500_000_000_000, 'NASDAQ'),
  ];

  assert.deepEqual(parseSymbolSearchQuery('NASDAQ:AAPL'), {
    text: 'aapl',
    exchange: 'nasdaq',
    perpetualOnly: false,
  });
  assert.deepEqual(parseSymbolSearchQuery('AAPL'), {
    text: 'aapl',
    exchange: '',
    perpetualOnly: false,
  });
  // The exchange half is a preference: the exact ticker still wins its tier, but among equals the
  // requested exchange sorts first.
  assert.deepEqual(symbolsOf(catalog, 'nasdaq:aapl'), ['AAPL', 'AAPL2']);
  assert.deepEqual(symbolsOf(catalog, 'bmv:aapl'), ['AAPL', 'AAPL2']);
}

// --- TradingView perpetual aliases -------------------------------------------------------------
{
  const catalog = [
    crypto('SKHYNIXUSDT', 'SKHYNIX', 'SKHYNIX / TetherUS'),
    perpetual('SKHYNIXUSDT', 'SKHYNIX'),
  ];

  assert.deepEqual(parseSymbolSearchQuery('BINANCE:SKHYNIXUSDT.P'), {
    text: 'skhynixusdt',
    exchange: 'binance',
    perpetualOnly: true,
  });
  assert.deepEqual(
    rank(catalog, 'SKHYNIXUSDT.P').options.map((option) => option.symbol),
    ['BINANCE_FUTURES:SKHYNIXUSDT'],
    'the .P spelling excludes a same-ticker spot market',
  );
  assert.equal(hasExactNonEquityMatch(catalog, 'SKHYNIXUSDT.P', getPublicTicker), true);
  assert.equal(hasExactNonEquityMatch(catalog, 'BINANCE:SKHYNIXUSDT.P', getPublicTicker), true);

  const preferredStock = stock('FOO.P', 'Foo Preferred', 1_000_000_000, 'NYSE');
  assert.deepEqual(
    rank([...catalog, preferredStock], 'FOO.P').options.map((option) => option.symbol),
    ['STOCK:FOO.P'],
    'a literal stock ticker ending in .P remains searchable',
  );
}

// --- Diacritics --------------------------------------------------------------------------------
{
  const catalog = [stock('NESN', 'Nestlé S.A.', 300_000_000_000, 'SIX')];
  assert.deepEqual(symbolsOf(catalog, 'nestle'), ['NESN']);
  assert.deepEqual(symbolsOf(catalog, 'nestlé'), ['NESN']);
}

// --- Crypto still ranks by its own popularity --------------------------------------------------
{
  const catalog = [
    crypto('BTCDOWNUSDT', 'BTCDOWN', 'BTCDOWN / TetherUS'),
    crypto('BTCUSDT', 'BTC', 'Bitcoin / TetherUS', 1_000),
  ];

  assert.deepEqual(symbolsOf(catalog, 'btc'), ['BTCUSDT', 'BTCDOWNUSDT']);
}

// --- Category tabs filter, and the limit caps the visible slice ---------------------------------
{
  const catalog = [
    stock('AAPL', 'Apple Inc.', 3_500_000_000_000),
    crypto('AAVEUSDT', 'AAVE', 'Aave / TetherUS'),
  ];

  assert.deepEqual(rank(catalog, 'aa', 'crypto').options.map((option) => option.symbol), [
    'AAVEUSDT',
  ]);
  assert.deepEqual(rank(catalog, 'aa', 'stocks').options.map((option) => option.symbol), [
    'STOCK:AAPL',
  ]);

  const capped = rank(catalog, 'aa', 'all', 1);
  assert.equal(capped.options.length, 1);
  assert.equal(capped.total, 2, 'total counts every match, not just the visible slice');
}

// --- An empty query keeps the catalog in its own order ------------------------------------------
{
  const catalog = [stock('MSFT', 'Microsoft Corporation', 1), stock('AAPL', 'Apple Inc.', 2)];
  assert.deepEqual(symbolsOf(catalog, '   '), ['MSFT', 'AAPL']);
}

// --- Metadata is the last resort ----------------------------------------------------------------
{
  const catalog = [stock('AAPL', 'Apple Inc.', 1, 'NASDAQ')];
  assert.equal(
    scoreSymbolOption(catalog[0]!, 'all', parseSymbolSearchQuery('nasdaq'), getPublicTicker),
    SYMBOL_MATCH_TIER.metadataContains,
  );
  assert.equal(
    scoreSymbolOption(catalog[0]!, 'all', parseSymbolSearchQuery('zzzz'), getPublicTicker),
    null,
  );
}

// --- Names match with or without a hyphen; tickers keep theirs -----------------------------------
{
  const index = (ticker: string, name: string, popularity?: number): SymbolSearchOption => ({
    symbol: `INDEX:${ticker}`,
    base: ticker,
    quote: '',
    name,
    exchange: 'INDEX',
    tags: ['index'],
    categories: ['indices'],
    color: '#fff',
    ...(popularity === undefined ? {} : { popularity }),
  });
  const catalog = [
    index('NDFD', 'Nasdaq 100 Stocks Above 5-Day Average', -1),
    index('^NDX', 'NASDAQ-100'),
    stock('BRK-B', 'Berkshire Hathaway Inc.', 12),
  ];
  // Either spelling ranks the real index above the popularity -1 breadth row.
  assert.deepEqual(symbolsOf(catalog, 'nasdaq 100'), ['^NDX', 'NDFD']);
  assert.deepEqual(symbolsOf(catalog, 'Nasdaq-100'), ['^NDX', 'NDFD']);
  assert.equal(
    scoreSymbolOption(catalog[1]!, 'all', parseSymbolSearchQuery('nasdaq 100'), getPublicTicker),
    SYMBOL_MATCH_TIER.exactName,
  );
  assert.equal(
    scoreSymbolOption(catalog[2]!, 'all', parseSymbolSearchQuery('brk-b'), getPublicTicker),
    SYMBOL_MATCH_TIER.exactTicker,
  );
  assert.equal(
    scoreSymbolOption(catalog[2]!, 'all', parseSymbolSearchQuery('brk b'), getPublicTicker),
    null,
  );
}

console.log('Symbol search ranking passed');
