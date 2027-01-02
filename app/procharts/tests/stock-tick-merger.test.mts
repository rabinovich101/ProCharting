import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { LIVE_QUOTE_FLUSH_MS, createLiveQuoteStore } from '../features/chart/lib/live-quote-store.ts';
import {
  STOCK_TICK_HOLD_MS,
  STOCK_TICK_MAX_GAP_MS,
  createStockTickMerger,
  type StockSnapshot,
} from '../features/chart/lib/stock-tick-merger.ts';
import type { StockTick } from '../lib/stock-ticks.ts';

const SYMBOL = 'STOCK:AAPL';
const QUOTE_TIME = Date.parse('2027-01-04T15:00:00Z');

const snapshot = (
  session: 'pre' | 'regular' | 'post' | 'closed',
  { last = 200, quoteTime = QUOTE_TIME as number | null, previousClose = 190 } = {},
): StockSnapshot => ({
  symbol: SYMBOL,
  previousClose,
  quoteTime,
  quote: {
    last,
    change: last - previousClose,
    changePercent: ((last - previousClose) / previousClose) * 100,
    high: 201,
    low: 189,
    volume: 1_000,
    quoteVolume: 200_000,
    session,
  },
});

const trade = (
  session: StockTick['session'],
  price: number,
  afterQuoteMs = 1_000,
): StockTick => ({ symbol: SYMBOL, session, price, time: QUOTE_TIME + afterQuoteMs });

const start = (context: TestContext) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = createLiveQuoteStore();
  const merger = createStockTickMerger(store);
  return {
    ...merger,
    wait: (ms: number) => context.mock.timers.tick(ms),
    read: () => {
      context.mock.timers.tick(LIVE_QUOTE_FLUSH_MS);
      return store.get(SYMBOL);
    },
  };
};

test('a regular trade moves Last and its change from the official previous close', (context) => {
  const { applySnapshots, applyTick, read } = start(context);
  applyTick(trade('regular', 205));
  assert.equal(read(), undefined, 'no previous close is known yet');

  applySnapshots([snapshot('regular')]);
  applyTick(trade('regular', 209));
  const quote = read()!;
  assert.equal(quote.last, 209);
  assert.equal(quote.change, 19);
  assert.equal(quote.changePercent, 10);
  assert.equal(quote.high, 209);
  assert.equal(quote.low, 189);
  assert.equal(quote.volume, 1_000);
});

test('an extended trade leaves Last alone and moves only the extended change', (context) => {
  const { applySnapshots, applyTick, read } = start(context);
  applySnapshots([snapshot('post')]);
  applyTick(trade('post', 202));
  const quote = read()!;
  assert.equal(quote.last, 200);
  assert.equal(quote.change, 10);
  assert.equal(quote.extendedChangePercent, 1);
});

test('a trade filed under another session than the snapshot waits for the poll', (context) => {
  const { applySnapshots, applyTick, read } = start(context);
  for (const [polled, traded] of [
    ['pre', 'regular'],
    ['post', 'regular'],
    ['regular', 'pre'],
    ['regular', 'post'],
    ['closed', 'post'],
  ] as const) {
    applySnapshots([snapshot(polled)]);
    applyTick(trade(traded, 205));
    assert.equal(read(), undefined, `${traded} trade over a ${polled} snapshot`);
  }
});

test('the opening trade waits for the poll that brings the new previous close', (context) => {
  const { applySnapshots, applyTick, read } = start(context);
  const open = STOCK_TICK_MAX_GAP_MS + 1;
  applySnapshots([snapshot('regular')]);
  applyTick(trade('regular', 205, open));
  assert.equal(read(), undefined);

  applySnapshots([
    snapshot('regular', { last: 204, previousClose: 200, quoteTime: QUOTE_TIME + open }),
  ]);
  applyTick(trade('regular', 205, open + 1_000));
  assert.equal(read()!.change, 5);
});

test('an undated snapshot and a trade older than the last one are ignored', (context) => {
  const { applySnapshots, applyTick, read } = start(context);
  applySnapshots([snapshot('regular', { quoteTime: null })]);
  applyTick(trade('regular', 205));
  assert.equal(read(), undefined);

  applySnapshots([snapshot('regular')]);
  applyTick(trade('regular', 205, -1));
  assert.equal(read(), undefined);
  applyTick(trade('regular', 206, 2_000));
  applyTick(trade('regular', 205, 1_000));
  assert.equal(read()!.last, 206);
});

test('the last regular trade stays Last after the close until the poll has caught up', (context) => {
  const { applySnapshots, applyTick, read } = start(context);
  applySnapshots([snapshot('regular')]);
  applyTick(trade('regular', 205, 5_000));
  applySnapshots([snapshot('post', { last: 203, quoteTime: QUOTE_TIME + 1_000 })]);
  applyTick(trade('post', 207.05, 6_000));
  assert.equal(read()!.last, 205);
  assert.equal(read()!.extendedChangePercent!.toFixed(6), '1.000000');

  applySnapshots([snapshot('post', { last: 205.5, quoteTime: QUOTE_TIME + 5_500 })]);
  applyTick(trade('post', 207.05, 7_000));
  assert.equal(read()!.last, 205.5);
});

test('an older poll answer does not pull a quiet stock back, and a dead stream gives way', (context) => {
  const { applySnapshots, applyTick, read, wait } = start(context);
  applySnapshots([snapshot('regular')]);
  applyTick(trade('regular', 205));
  assert.equal(read()!.last, 205);

  wait(STOCK_TICK_HOLD_MS - LIVE_QUOTE_FLUSH_MS);
  applySnapshots([snapshot('regular')]);
  assert.equal(read()!.last, 205);

  applySnapshots([snapshot('regular')]);
  assert.equal(read(), undefined, 'past the hold the poll shows again');
});

test('a poll answer with a later trade wins at once, and a later trade wins it back', (context) => {
  const { applySnapshots, applyTick, read, wait } = start(context);
  applySnapshots([snapshot('regular')]);
  applyTick(trade('regular', 205));
  assert.equal(read()!.last, 205);
  const later = snapshot('regular', { last: 206, quoteTime: QUOTE_TIME + 2_000 });
  applySnapshots([later]);
  assert.equal(read()!.last, 206);
  applyTick(trade('regular', 207, 3_000));
  assert.equal(read()!.last, 207);

  wait(STOCK_TICK_HOLD_MS);
  applySnapshots([later]);
  assert.equal(read(), undefined, 'a poll alone does not keep the quote live');
});
