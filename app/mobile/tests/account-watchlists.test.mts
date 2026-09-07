import assert from 'node:assert/strict';
import test from 'node:test';
import {
  accountWatchlistAssets,
  buildAccountWatchlistSections,
  createAccountAsset,
} from '../features/watchlist/lib/account-watchlists.ts';
import { fetchWatchlistQuotes } from '../features/watchlist/api/watchlist-api.ts';
import { createAuthFetch } from '../features/auth/lib/auth-fetch.ts';
import type { SavedWatchlist } from '../../procharts/types/saved-watchlists.ts';

const list: SavedWatchlist = {
  id: 'real',
  name: 'Investments',
  shared: false,
  createdAt: 1,
  updatedAt: 2,
  sections: [
    {
      id: 'mixed',
      name: 'Long term',
      collapsed: false,
      symbols: ['STOCK:AAPL', 'SOLUSDT', 'INDEX:^GSPC'],
    },
    {
      id: 'other',
      name: 'Other venue',
      collapsed: false,
      symbols: ['BYBIT:SOLUSDT', 'STOCK:AAPL'],
    },
  ],
};

test('saved sections retain mixed assets, order and repeat membership across sections', () => {
  const assets = accountWatchlistAssets(list);
  assert.deepEqual(
    assets.map(({ symbol }) => symbol),
    ['STOCK:AAPL', 'SOLUSDT', 'INDEX:^GSPC', 'BYBIT:SOLUSDT'],
  );
  const sections = buildAccountWatchlistSections(list, assets, '', 'default');
  assert.deepEqual(
    sections.map(({ title }) => title),
    ['Long term', 'Other venue'],
  );
  assert.deepEqual(
    sections[0]?.data.map(({ symbol }) => symbol),
    list.sections[0]?.symbols,
  );
  assert.deepEqual(
    sections[1]?.data.map(({ symbol }) => symbol),
    list.sections[1]?.symbols,
  );
  assert.equal(buildAccountWatchlistSections(list, assets, 'apple', 'default').length, 2);
  assert.deepEqual(accountWatchlistAssets(undefined), []);
  assert.equal(createAccountAsset('STOCK:AAPL').badgeTextColor, undefined);
  assert.equal(createAccountAsset('STOCK:UNKNOWN').badgeTextColor, 'dark');
  const sorted = buildAccountWatchlistSections(list, assets, '', 'symbol');
  assert.deepEqual(
    sorted[0]?.data.map(({ displaySymbol }) => displaySymbol),
    ['^GSPC', 'AAPL', 'SOLUSDT'],
  );
});

test('account quotes route exact provider symbols including assets outside the sample catalog', async (t) => {
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    requests.push(input);
    const symbols = new URL(input).searchParams.get('symbols')!.split(',');
    return Response.json({
      tickers: symbols.map((symbol) => ({
        symbol,
        lastPrice: 123,
        priceChange: 1,
        priceChangePercent: 0.8,
      })),
    });
  });
  const assets = await fetchWatchlistQuotes(
    accountWatchlistAssets(list),
    undefined,
    'https://quotes.example',
  );
  assert.equal(new URL(requests[0]!).searchParams.get('symbols'), 'AAPL,^GSPC');
  assert.equal(new URL(requests[1]!).searchParams.get('symbols'), 'SOLUSDT');
  assert.deepEqual(
    assets.map(({ quoteStatus }) => quoteStatus),
    ['ready', 'ready', 'ready', 'unsupported'],
  );
  assert.equal(assets[0]?.displaySymbol, 'AAPL');
  assert.equal(assets[3]?.symbol, 'BYBIT:SOLUSDT');
  assert.equal(assets[3]?.price, null);
});

test('unsupported venue and expression identities never borrow another market quote', () => {
  for (const symbol of ['BYBIT:BTCUSDT', 'BINANCE_FUTURES:BTCUSDT', 'STOCK:AAPL/STOCK:MSFT']) {
    assert.equal(createAccountAsset(symbol).quoteRequest, null);
    assert.equal(createAccountAsset(symbol).quoteStatus, 'unsupported');
  }
  assert.deepEqual(createAccountAsset('FOREX:EURUSD=X').quoteRequest, {
    venue: 'stocks',
    symbol: 'EURUSD=X',
  });
});

test('account transport allows only exact read-only watchlist path on the authenticated origin', async () => {
  const requests: string[] = [];
  const request = createAuthFetch('https://account.example', async (input) => {
    requests.push(String(input));
    return Response.json([]);
  });
  await request('https://account.example/rest/v1/user_watchlists?user_id=eq.owner');
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    await assert.rejects(request('https://account.example/rest/v1/user_watchlists', { method }));
    await assert.rejects(
      request(new Request('https://account.example/rest/v1/user_watchlists', { method })),
    );
  }
  await assert.rejects(request('https://different.example/rest/v1/user_watchlists'));
  await assert.rejects(request('https://account.example/rest/v1/user_watchlists/extra'));
  assert.equal(requests.length, 1);
});
