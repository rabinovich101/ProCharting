import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SearchRequestError,
  fetchCryptoCatalog,
  filterCryptoCatalog,
  searchResultAsset,
  searchStocks,
} from '../features/chart/api/search-api.ts';

const CATALOG = [
  { symbol: 'BABYBTC', base: 'BABY', quote: 'BTC' },
  { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' },
  { symbol: 'BTCUSDC', base: 'BTC', quote: 'USDC' },
  { symbol: 'WBTCUSDT', base: 'WBTC', quote: 'USDT' },
  { symbol: 'ETHBTC', base: 'ETH', quote: 'BTC' },
];

test('asks the symbol directory for the query and keeps stocks and indices apart', async (t) => {
  const calls: URL[] = [];
  t.mock.method(globalThis, 'fetch', (input: string) => {
    calls.push(new URL(input));
    return Promise.resolve(
      Response.json({
        results: [
          { symbol: 'BABA', name: 'Alibaba Group Holding Limited', exchange: 'NYSE', kind: 'stock' },
          { symbol: '^GSPC', name: 'S&P 500', exchange: 'SNP', kind: 'index' },
          { name: 'Nameless row' },
          { symbol: '  ', name: 'Blank symbol' },
        ],
        source: 'directory',
      }),
    );
  });
  const results = await searchStocks(' baba ', undefined, 'https://search.example/');
  assert.equal(calls[0]?.pathname, '/api/symbols/search');
  assert.equal(calls[0]?.searchParams.get('q'), 'baba');
  assert.deepEqual(results, [
    {
      id: 'stocks:BABA',
      symbol: 'BABA',
      name: 'Alibaba Group Holding Limited',
      exchange: 'NYSE',
      kind: 'stock',
      quoteRequest: { venue: 'stocks', symbol: 'BABA' },
      unit: 'USD',
    },
    {
      id: 'stocks:^GSPC',
      symbol: '^GSPC',
      name: 'S&P 500',
      exchange: 'SNP',
      kind: 'index',
      quoteRequest: { venue: 'stocks', symbol: '^GSPC' },
      unit: 'USD',
    },
  ]);
});

test('an empty query never leaves the device, and a failed request is a SearchRequestError', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(new Response('nope', { status: 502 })),
  );
  assert.deepEqual(await searchStocks('   ', undefined, 'https://search.example'), []);
  assert.equal(fetchMock.mock.callCount(), 0);
  await assert.rejects(searchStocks('aapl', undefined, 'https://search.example'), SearchRequestError);
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(Response.json({ unexpected: true })));
  await assert.rejects(searchStocks('aapl', undefined, 'https://search.example'), SearchRequestError);
});

test('reads the Binance catalog and drops rows without a base or quote', async (t) => {
  t.mock.method(globalThis, 'fetch', (input: string) => {
    assert.equal(new URL(input).pathname, '/api/binance/tickers');
    return Promise.resolve(
      Response.json({
        tickers: [
          { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT', iconUrl: '/logo' },
          { symbol: 'BROKEN', base: '', quote: 'USDT' },
          { symbol: 'ALSO', base: 'ALSO' },
        ],
      }),
    );
  });
  assert.deepEqual(await fetchCryptoCatalog(undefined, 'https://search.example'), [
    { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' },
  ]);
});

test('ranks the exact pair, then the base, USDT quotes first, then anything containing the query', () => {
  assert.deepEqual(
    filterCryptoCatalog(CATALOG, 'btc').map((result) => result.symbol),
    ['BTCUSDT', 'BTCUSDC', 'WBTCUSDT', 'BABYBTC', 'ETHBTC'],
  );
  assert.equal(filterCryptoCatalog(CATALOG, 'ethbtc')[0]?.symbol, 'ETHBTC');
  assert.deepEqual(filterCryptoCatalog(CATALOG, ''), []);
  assert.deepEqual(filterCryptoCatalog(CATALOG, 'zzz'), []);
  assert.equal(filterCryptoCatalog(CATALOG, 'btc', 2).length, 2);
  const [first] = filterCryptoCatalog(CATALOG, 'baby');
  assert.deepEqual(first, {
    id: 'binance:BABYBTC',
    symbol: 'BABYBTC',
    name: 'BABY / BTC',
    exchange: 'Binance',
    kind: 'crypto',
    quoteRequest: { venue: 'binance', symbol: 'BABYBTC' },
    unit: 'BTC',
  });
});

test('a result becomes a chartable asset with explicit venue routing and no invented quote', () => {
  const index = searchResultAsset({
    id: 'stocks:^GSPC',
    symbol: '^GSPC',
    name: 'S&P 500',
    exchange: 'SNP',
    kind: 'index',
    quoteRequest: { venue: 'stocks', symbol: '^GSPC' },
    unit: 'USD',
  });
  assert.equal(index.symbol, '^GSPC');
  assert.equal(index.displaySymbol, 'GSPC');
  assert.equal(index.badge, 'G');
  assert.equal(index.badgeColor, 'blue');
  assert.equal(index.category, 'index');
  assert.equal(index.price, null);
  assert.equal(index.quoteStatus, 'loading');
  assert.deepEqual(index.quoteRequest, { venue: 'stocks', symbol: '^GSPC' });
  assert.equal(index.exchange, 'SNP');

  const pair = searchResultAsset(filterCryptoCatalog(CATALOG, 'ethbtc')[0]!);
  assert.equal(pair.displaySymbol, undefined);
  assert.equal(pair.decimals, 8);
  assert.equal(pair.unit, 'BTC');
  assert.equal(pair.badgeColor, 'purple');
  assert.equal(searchResultAsset(filterCryptoCatalog(CATALOG, 'btcusdt')[0]!).decimals, 2);
});
