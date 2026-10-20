import assert from 'node:assert/strict';
import test from 'node:test';
import { searchResultAsset } from '../features/chart/api/search-api.ts';
import {
  getFinancialsChartKey,
  readDirectorySymbol,
} from '../features/financials/lib/financials-chart-key.ts';
import { createAccountAsset } from '../features/watchlist/lib/account-watchlists.ts';
import { DEFAULT_ASSETS } from '../features/watchlist/data/default-watchlist.ts';

const seed = (symbol: string) => {
  const asset = DEFAULT_ASSETS.find((candidate) => candidate.symbol === symbol);
  assert.ok(asset, symbol);
  return asset;
};

test('a seeded stock or ETF gets the STOCK: key; crypto and indices get none', () => {
  assert.equal(getFinancialsChartKey(seed('AAPL')), 'STOCK:AAPL');
  assert.equal(getFinancialsChartKey(seed('SPY')), 'STOCK:SPY');
  // SPX quotes from the stocks venue as ^GSPC, which is not a listing.
  assert.equal(getFinancialsChartKey(seed('SPX')), null);
  assert.equal(getFinancialsChartKey(seed('BTCUSDT')), null);
});

test("an account row keeps the website's STOCK: identity and no other venue's", () => {
  assert.equal(getFinancialsChartKey(createAccountAsset('STOCK:MSFT')), 'STOCK:MSFT');
  assert.equal(getFinancialsChartKey(createAccountAsset('STOCK:BRK.B')), 'STOCK:BRK.B');
  for (const symbol of ['INDEX:SPX', 'FOREX:EURUSD', 'COMMODITY:GC1!', 'BOND:US10Y', 'ETHUSDT']) {
    assert.equal(getFinancialsChartKey(createAccountAsset(symbol)), null, symbol);
  }
});

test('a searched stock gets a key; a searched index does not', () => {
  const stock = searchResultAsset({
    id: 'stocks:BRK-B',
    symbol: 'BRK-B',
    name: 'Berkshire Hathaway Inc.',
    exchange: 'NYSE',
    kind: 'stock',
    quoteRequest: { venue: 'stocks', symbol: 'BRK-B' },
    unit: 'USD',
  });
  assert.equal(getFinancialsChartKey(stock), 'STOCK:BRK-B');
  const index = searchResultAsset({
    id: 'stocks:^NDX',
    symbol: '^NDX',
    name: 'Nasdaq 100',
    exchange: 'NASDAQ',
    kind: 'index',
    quoteRequest: { venue: 'stocks', symbol: '^NDX' },
    unit: 'USD',
  });
  assert.equal(getFinancialsChartKey(index), null);
});

test("asset details is asked for the symbol directory's spelling", () => {
  assert.equal(readDirectorySymbol('STOCK:BRK-B'), 'BRK.B');
  assert.equal(readDirectorySymbol('STOCK:AAPL'), 'AAPL');
  assert.equal(readDirectorySymbol('STOCK:^GSPC'), null);
});
