import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchWatchlistQuotes } from '../features/watchlist/api/watchlist-api.ts';
import { createAccountAsset } from '../features/watchlist/lib/account-watchlists.ts';
import type { WatchlistAsset } from '../features/watchlist/types/watchlist.ts';

function accountAssets(): WatchlistAsset[] {
  return [
    ...Array.from({ length: 52 }, (_, index) => `STOCK:TEST${index}`),
    ...Array.from({ length: 42 }, (_, index) => `COIN${index}USDT`),
  ].map(createAccountAsset);
}

function ticker(symbol: string) {
  return { symbol, lastPrice: 125, priceChange: 1, priceChangePercent: 0.8 };
}

test('loads every saved symbol beyond both provider caps, with concurrent batches and venues', async (t) => {
  const requests: { path: string; symbols: string[] }[] = [];
  const pending: Array<() => void> = [];
  t.mock.method(globalThis, 'fetch', (input: string) => {
    const url = new URL(input);
    const symbols = url.searchParams.get('symbols')!.split(',');
    requests.push({ path: url.pathname, symbols });
    return new Promise<Response>((resolve) => {
      // Match the real endpoints' truncation so any oversized request loses its tail.
      const cap = url.pathname.includes('/stocks/') ? 50 : 40;
      pending.push(() => resolve(Response.json({ tickers: symbols.slice(0, cap).map(ticker) })));
    });
  });
  const assets = accountAssets();
  const request = fetchWatchlistQuotes(assets);
  assert.equal(requests.length, 4);
  assert.deepEqual(
    requests.map(({ path, symbols }) => [path, symbols.length]),
    [
      ['/api/stocks/snapshots', 50],
      ['/api/stocks/snapshots', 2],
      ['/api/binance/ticker24', 40],
      ['/api/binance/ticker24', 2],
    ],
  );
  for (const release of pending) release();
  const result = await request;
  assert.deepEqual(
    result.map(({ symbol }) => symbol),
    assets.map(({ symbol }) => symbol),
  );
  assert.ok(result.every(({ quoteStatus, price }) => quoteStatus === 'ready' && price === 125));
  assert.equal(new Set(requests.flatMap(({ symbols }) => symbols)).size, assets.length);
});

test('one failed batch per venue preserves successful batches and marks only missing quotes', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const symbols = new URL(input).searchParams.get('symbols')!.split(',');
    if (symbols[0] === 'TEST50' || symbols[0] === 'COIN40USDT') {
      return new Response('Provider unavailable', { status: 502 });
    }
    return Response.json({ tickers: symbols.map(ticker) });
  });
  const assets = accountAssets().map(
    (asset): WatchlistAsset =>
      asset.symbol === 'STOCK:TEST50' || asset.symbol === 'COIN40USDT'
        ? {
            ...asset,
            price: 100,
            change: 2,
            changePercent: 2.04,
            quoteStatus: 'ready',
            receivedAt: 1234,
          }
        : asset,
  );
  const result = await fetchWatchlistQuotes(assets);
  assert.equal(result.filter(({ quoteStatus }) => quoteStatus === 'ready').length, 90);
  for (const symbol of ['STOCK:TEST50', 'COIN40USDT']) {
    const stale = result.find((asset) => asset.symbol === symbol);
    assert.equal(stale?.quoteStatus, 'stale');
    assert.equal(stale?.price, 100);
    assert.equal(stale?.receivedAt, 1234);
  }
  for (const symbol of ['STOCK:TEST51', 'COIN41USDT']) {
    const missing = result.find((asset) => asset.symbol === symbol);
    assert.equal(missing?.quoteStatus, 'unavailable');
    assert.equal(missing?.price, null);
  }
});

test('account cancellation aborts every pending batch and rejects the combined refresh', async (t) => {
  const signals: AbortSignal[] = [];
  t.mock.method(globalThis, 'fetch', (_input: string, init: RequestInit) => {
    assert.ok(init.signal);
    signals.push(init.signal);
    return new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(new Error('Cancelled')), { once: true });
    });
  });
  const controller = new AbortController();
  const request = fetchWatchlistQuotes(accountAssets(), controller.signal);
  assert.equal(signals.length, 4);
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
  assert.ok(signals.every(({ aborted }) => aborted));
});

test('each pending batch retains the request deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals: AbortSignal[] = [];
  t.mock.method(globalThis, 'fetch', (_input: string, init: RequestInit) => {
    assert.ok(init.signal);
    signals.push(init.signal);
    return new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(new Error('Timed out')), { once: true });
    });
  });
  const request = fetchWatchlistQuotes(accountAssets());
  t.mock.timers.tick(12_000);
  const result = await request;
  assert.equal(signals.length, 4);
  assert.ok(signals.every(({ aborted }) => aborted));
  assert.ok(result.every(({ quoteStatus }) => quoteStatus === 'unavailable'));
});
