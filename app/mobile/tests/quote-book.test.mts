import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import {
  LIVE_QUOTE_FLUSH_MS,
  LIVE_QUOTE_HOLD_MS,
} from '../../procharts/features/chart/lib/live-quote-store.ts';
import { createAccountAsset } from '../features/watchlist/lib/account-watchlists.ts';
import { createQuoteBook, type QuoteBook } from '../features/watchlist/lib/quote-book.ts';
import type { WatchlistAsset } from '../features/watchlist/types/watchlist.ts';

const SOURCE = ['BTCUSDT', 'STOCK:AAPL', 'BYBIT:BTCUSDT'].map(createAccountAsset);

const quote = (last: number) => ({
  last,
  change: 5,
  changePercent: 1,
  high: last,
  low: last,
  volume: 1,
  quoteVolume: 1,
});

const polled = (book: QuoteBook, price: number): WatchlistAsset[] =>
  book.getLatest().map((asset) =>
    asset.quoteStatus === 'unsupported'
      ? asset
      : { ...asset, price, change: 1, changePercent: 1, quoteStatus: 'ready', receivedAt: 1 },
  );

const failed = (assets: readonly WatchlistAsset[]): WatchlistAsset[] =>
  assets.map((asset) =>
    asset.quoteStatus === 'unsupported'
      ? asset
      : { ...asset, quoteStatus: asset.price === null ? 'unavailable' : 'stale' },
  );

function open(t: TestContext): QuoteBook {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  return createQuoteBook(SOURCE);
}

test('streams only the pairs the poll quotes from Binance spot', (t) => {
  assert.deepEqual(open(t).tickers, ['BTCUSDT']);
});

test('ticks reach their row in batches and leave the collection alone', (t) => {
  const book = open(t);
  book.applyPoll(polled(book, 100));
  const assets = book.getAssets();
  const apple = book.getAsset('STOCK:AAPL');
  let notified = 0;
  book.subscribe(() => (notified += 1));

  book.pushTick('BTCUSDT', quote(101));
  book.pushTick('BTCUSDT', quote(102));
  book.pushTick('UNKNOWN', quote(1));
  assert.equal(book.getAsset('BTCUSDT')?.price, 100);
  t.mock.timers.tick(LIVE_QUOTE_FLUSH_MS);

  const row = book.getAsset('BTCUSDT');
  assert.deepEqual(
    [row?.price, row?.change, row?.quoteStatus, row?.source, row?.receivedAt],
    [102, 5, 'ready', 'Binance', 1_000_000],
  );
  assert.equal(notified, 1);
  assert.equal(book.getAssets(), assets);
  assert.equal(book.getAsset('STOCK:AAPL'), apple);
});

test('a tick that changes a row status republishes the collection', (t) => {
  const book = open(t);
  book.applyPoll(failed(book.getLatest()));
  assert.equal(book.getAssets()[0]?.quoteStatus, 'unavailable');
  book.pushTick('BTCUSDT', quote(101));
  t.mock.timers.tick(LIVE_QUOTE_FLUSH_MS);
  assert.equal(book.getAssets()[0]?.quoteStatus, 'ready');
});

test('a fresh tick outranks the poll, an old one gives way', (t) => {
  const book = open(t);
  book.pushTick('BTCUSDT', quote(105));
  t.mock.timers.tick(LIVE_QUOTE_HOLD_MS);
  book.applyPoll(polled(book, 100));
  assert.equal(book.getAsset('BTCUSDT')?.price, 105);
  assert.equal(book.getAsset('STOCK:AAPL')?.price, 100);

  t.mock.timers.tick(1);
  book.applyPoll(polled(book, 100));
  assert.equal(book.getAsset('BTCUSDT')?.price, 100);
});

test('a failed poll marks the last shown price stale, not the one it started from', (t) => {
  const book = open(t);
  book.applyPoll(polled(book, 100));
  const requested = book.getLatest();
  book.pushTick('BTCUSDT', quote(105));
  t.mock.timers.tick(LIVE_QUOTE_HOLD_MS + 1);
  book.applyPoll(failed(requested));
  const row = book.getAsset('BTCUSDT');
  assert.deepEqual([row?.price, row?.quoteStatus], [105, 'stale']);
});

test('going to the background keeps the prices as stale and cancels the waiting batch', (t) => {
  const book = open(t);
  book.applyPoll(polled(book, 100));
  book.pushTick('BTCUSDT', quote(105));
  book.markStale();
  t.mock.timers.tick(LIVE_QUOTE_FLUSH_MS);
  assert.deepEqual(
    book.getAssets().map(({ price, quoteStatus }) => [price, quoteStatus]),
    [[100, 'stale'], [100, 'stale'], [null, 'unsupported']],
  );
  // Nothing streamed before the pause holds off the poll after it.
  book.applyPoll(polled(book, 107));
  assert.equal(book.getAsset('BTCUSDT')?.price, 107);
});
