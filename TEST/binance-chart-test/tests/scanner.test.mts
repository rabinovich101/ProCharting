import assert from 'node:assert/strict';

import {
  applyScannerQuery,
  isUsdEquivalentQuote,
  parseScannerSearchParams,
  type ScannerRow,
} from '../lib/scanner';

assert.equal(isUsdEquivalentQuote('USDT'), true);
assert.equal(isUsdEquivalentQuote('usd'), true);
assert.equal(isUsdEquivalentQuote('BTC'), false);
assert.equal(isUsdEquivalentQuote('JPY'), false);

const rows: ScannerRow[] = [
  {
    id: 'STOCK:AAPL',
    symbol: 'AAPL',
    name: 'Apple Inc.',
    assetGroup: 'stocks',
    venue: 'stocks',
    market: 'NASDAQ',
    currency: 'USD',
    price: 210,
    change: 3,
    changePercent: 1.45,
    high: 212,
    low: 205,
    volume: 50_000_000,
    quoteVolume: 10_500_000_000,
  },
  {
    id: 'BTCUSDT',
    symbol: 'BTCUSDT',
    name: 'BTC / USDT',
    assetGroup: 'spot',
    venue: 'binance-spot',
    market: 'Binance',
    currency: 'USDT',
    price: 65_000,
    change: -1_000,
    changePercent: -1.51,
    high: 67_000,
    low: 64_500,
    volume: 20_000,
    quoteVolume: 1_300_000_000,
  },
  {
    id: 'STOCK:NVDA',
    symbol: 'NVDA',
    name: 'NVIDIA Corporation',
    assetGroup: 'stocks',
    venue: 'stocks',
    market: 'NASDAQ',
    currency: 'USD',
    price: 180,
    change: 6,
    changePercent: 3.45,
    high: 182,
    low: 174,
    volume: 80_000_000,
    quoteVolume: 14_400_000_000,
  },
];

const defaults = parseScannerSearchParams(new URLSearchParams());
assert.deepEqual(defaults.assetGroups, ['stocks']);
assert.equal(defaults.sort, 'quoteVolume');
assert.equal(defaults.limit, 50);

const combined = parseScannerSearchParams(
  new URLSearchParams({
    assets: 'stocks,spot,unknown',
    minChange: '2',
    sort: 'changePercent',
    direction: 'desc',
  }),
);
assert.deepEqual(combined.assetGroups, ['stocks', 'spot']);

const filtered = applyScannerQuery(rows, combined);
assert.equal(filtered.total, 1);
assert.equal(filtered.rows[0]?.symbol, 'NVDA');

const dynamicFilters = parseScannerSearchParams(
  new URLSearchParams({
    assets: 'stocks,spot',
    filters: JSON.stringify([
      { field: 'price', operator: 'between', value: '175', valueTo: '220' },
      { field: 'market', operator: 'is', value: 'NASDAQ' },
    ]),
  }),
);
const dynamicallyFiltered = applyScannerQuery(rows, dynamicFilters);
assert.deepEqual(
  dynamicallyFiltered.rows.map((row) => row.symbol),
  ['NVDA', 'AAPL'],
);

const invalidDynamicFilters = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([
      { field: 'marketCap', operator: 'gt', value: '1' },
      { field: 'market', operator: 'gt', value: 'NASDAQ' },
    ]),
  }),
);
assert.deepEqual(invalidDynamicFilters.fieldFilters, []);

const searched = applyScannerQuery(rows, {
  ...defaults,
  assetGroups: ['stocks', 'spot'],
  query: 'apple',
  sort: 'symbol',
  direction: 'asc',
});
assert.equal(searched.total, 1);
assert.equal(searched.rows[0]?.id, 'STOCK:AAPL');

const paged = applyScannerQuery(rows, {
  ...defaults,
  limit: 1,
  offset: 1,
  sort: 'quoteVolume',
  direction: 'desc',
});
assert.equal(paged.total, 2);
assert.equal(paged.rows[0]?.symbol, 'AAPL');

console.log('Scanner query parsing, filtering, sorting, and pagination passed');
