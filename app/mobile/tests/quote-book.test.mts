import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import {
  LIVE_QUOTE_FLUSH_MS,
  LIVE_QUOTE_HOLD_MS,
} from '../../procharts/features/chart/lib/live-quote-store.ts';
import {
  buildAccountWatchlistSections,
  createAccountAsset,
} from '../features/watchlist/lib/account-watchlists.ts';
import { createQuoteBook, type QuoteBook } from '../features/watchlist/lib/quote-book.ts';
import { buildWatchlistSections } from '../features/watchlist/lib/watchlist-selectors.ts';
import type { WatchlistAsset } from '../features/watchlist/types/watchlist.ts';

const SOURCE = ['BTCUSDT', 'STOCK:AAPL', 'BYBIT:BTCUSDT'].map(createAccountAsset);

const quote = (last: number, changePercent = 1) => ({
  last,
  change: 5,
  changePercent,
  high: last,
  low: last,
  volume: 1,
  quoteVolume: 1,
});

const polled = (book: QuoteBook, price: number): WatchlistAsset[] =>
  book.getLatest().map((asset) =>
    asset.quoteStatus === 'unsupported'
      ? asset
      : { ...asset, price, change: 1, changePercent: 1, quoteStatus: 'ready', receivedAt: Date.now() },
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

test('a poll that failed before the row had a price keeps the streamed one as stale', (t) => {
  const book = open(t);
  const requested = book.getLatest();
  book.pushTick('BTCUSDT', quote(105));
  t.mock.timers.tick(LIVE_QUOTE_HOLD_MS + 1);
  book.applyPoll(failed(requested));
  assert.deepEqual(
    book.getAssets().map(({ price, quoteStatus }) => [price, quoteStatus]),
    [[105, 'stale'], [null, 'unavailable'], [null, 'unsupported']],
  );
});

test('an answer held back by the other venue does not replace a later tick', (t) => {
  const book = open(t);
  const answer = polled(book, 100);
  t.mock.timers.tick(1_000);
  book.pushTick('BTCUSDT', quote(105));
  t.mock.timers.tick(LIVE_QUOTE_HOLD_MS + 1);
  book.applyPoll(answer);
  assert.equal(book.getAsset('BTCUSDT')?.price, 105);
  assert.equal(book.getAsset('STOCK:AAPL')?.price, 100);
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

const PAIRS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
const SAVED = {
  id: 'saved',
  name: 'Saved',
  shared: false,
  createdAt: 1,
  updatedAt: 1,
  sections: [{ id: 'pairs', name: 'Pairs', collapsed: false, symbols: PAIRS }],
};

const gainers = (book: QuoteBook): string =>
  buildAccountWatchlistSections(SAVED, book.getRanked(), '', 'change')
    .flatMap(({ data }) => data.map(({ symbol }) => symbol.slice(0, 3)))
    .join(' ');

const answer = (book: QuoteBook, percents: readonly number[]): WatchlistAsset[] =>
  book.getLatest().map((asset, index) => ({
    ...asset,
    price: 100,
    change: 1,
    changePercent: percents[index] ?? 0,
    quoteStatus: 'ready',
    receivedAt: Date.now(),
  }));

test('a refresh ranks by a tick still waiting in the batch, at first load and on return', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const book = createQuoteBook(PAIRS.map(createAccountAsset));
  book.pushTick('ETHUSDT', quote(100, 5));
  t.mock.timers.tick(LIVE_QUOTE_FLUSH_MS - 150);
  book.applyPoll(answer(book, [1, 5, 2]));
  assert.equal(book.getAsset('ETHUSDT')?.changePercent, 5);
  assert.equal(gainers(book), 'ETH SOL BTC');

  t.mock.timers.tick(LIVE_QUOTE_HOLD_MS + 1);
  book.applyPoll(answer(book, [1, -9, 2]));
  assert.equal(gainers(book), 'SOL BTC ETH');
  book.markStale();
  book.pushTick('ETHUSDT', quote(100, 5));
  t.mock.timers.tick(LIVE_QUOTE_FLUSH_MS - 150);
  book.applyPoll(answer(book, [1, 5, 2]));
  assert.equal(gainers(book), 'ETH SOL BTC');
});

test('picking a sort shows and ranks a tick still waiting in the batch', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const book = createQuoteBook(PAIRS.map(createAccountAsset));
  book.applyPoll(answer(book, [1, 5, 2]));
  book.pushTick('BTCUSDT', quote(100, 9));
  book.rank();
  assert.equal(book.getAsset('BTCUSDT')?.changePercent, 9);
  assert.equal(gainers(book), 'BTC ETH SOL');
});

for (const [collection, sections] of [
  ['sample', (assets: readonly WatchlistAsset[]) => buildWatchlistSections(assets, '', 'change')],
  [
    'account',
    (assets: readonly WatchlistAsset[]) =>
      buildAccountWatchlistSections(SAVED, assets, '', 'change'),
  ],
] as const) {
  test(`gainers of the ${collection} list rank on a pick or a refresh, and hold between`, (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    const book = createQuoteBook(PAIRS.map(createAccountAsset));
    const order = (): string =>
      sections(book.getRanked())
        .flatMap(({ data }) => data.map(({ symbol }) => symbol.slice(0, 3)))
        .join(' ');
    const poll = (percents: Record<string, number>): void =>
      book.applyPoll(
        book.getLatest().map((asset) => {
          const changePercent = percents[asset.symbol];
          return changePercent === undefined
            ? { ...asset, quoteStatus: 'unavailable' }
            : {
                ...asset,
                price: 100,
                change: 1,
                changePercent,
                quoteStatus: 'ready',
                receivedAt: Date.now(),
              };
        }),
      );
    const tick = (symbol: string, percent: number): void => {
      book.pushTick(symbol, quote(100, percent));
      t.mock.timers.tick(LIVE_QUOTE_FLUSH_MS);
    };

    poll({ BTCUSDT: 2, ETHUSDT: 1 });
    assert.equal(order(), 'BTC ETH SOL');
    tick('ETHUSDT', 5);
    assert.equal(order(), 'BTC ETH SOL');
    book.rank();
    assert.equal(order(), 'ETH BTC SOL');

    // SOL goes from unavailable to live, and BTC takes the lead: neither moves a row.
    tick('SOLUSDT', 9);
    tick('BTCUSDT', 7);
    assert.equal(book.getAsset('SOLUSDT')?.quoteStatus, 'ready');
    assert.equal(order(), 'ETH BTC SOL');
    book.markStale();
    assert.equal(order(), 'ETH BTC SOL');

    poll({ BTCUSDT: 3, ETHUSDT: 1, SOLUSDT: 4 });
    assert.equal(order(), 'SOL BTC ETH');
  });
}
