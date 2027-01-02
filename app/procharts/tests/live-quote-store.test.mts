import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  LIVE_QUOTE_FLUSH_MS,
  LIVE_QUOTE_HOLD_MS,
  createLiveQuoteStore,
} from '../features/chart/lib/live-quote-store.ts';

const quote = (last: number) => ({
  last,
  change: 1,
  changePercent: 1,
  high: last,
  low: last,
  volume: 1,
  quoteVolume: 1,
});

test('a burst publishes once, with the newest quote of each symbol', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = createLiveQuoteStore();
  let published = 0;
  store.subscribe(() => (published += 1));

  store.push('BTCUSDT', quote(1));
  store.push('BTCUSDT', quote(2));
  store.push('ETHUSDT', quote(3));
  assert.equal(store.get('BTCUSDT'), undefined);

  context.mock.timers.tick(LIVE_QUOTE_FLUSH_MS);
  assert.equal(published, 1);
  assert.equal(store.get('BTCUSDT')?.last, 2);
  assert.equal(store.get('ETHUSDT')?.last, 3);
});

test('a symbol that did not tick keeps its quote object, so its row does not re-render', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = createLiveQuoteStore();
  store.push('BTCUSDT', quote(1));
  context.mock.timers.tick(LIVE_QUOTE_FLUSH_MS);
  const before = store.get('BTCUSDT');
  const all = store.getAll();

  store.push('ETHUSDT', quote(3));
  context.mock.timers.tick(LIVE_QUOTE_FLUSH_MS);
  assert.equal(store.get('BTCUSDT'), before);
  assert.notEqual(store.getAll(), all);
});

test('the poll replaces a streamed quote only after the hold', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = createLiveQuoteStore();
  store.push('BTCUSDT', quote(1));
  context.mock.timers.tick(LIVE_QUOTE_HOLD_MS);
  store.yieldToPoll(['BTCUSDT']);
  assert.equal(store.get('BTCUSDT')?.last, 1);

  context.mock.timers.tick(1);
  store.yieldToPoll(['ETHUSDT']);
  assert.equal(store.get('BTCUSDT')?.last, 1, 'a poll that did not answer for it has no say');
  store.yieldToPoll(['BTCUSDT']);
  assert.equal(store.get('BTCUSDT'), undefined);
});

test('a symbol off the list loses its quote, published or waiting', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = createLiveQuoteStore();
  store.push('BTCUSDT', quote(1));
  store.push('ETHUSDT', quote(2));
  context.mock.timers.tick(LIVE_QUOTE_FLUSH_MS);
  store.push('SOLUSDT', quote(3));
  store.retain(['ETHUSDT']);
  context.mock.timers.tick(LIVE_QUOTE_FLUSH_MS);
  assert.deepEqual([...store.getAll().keys()], ['ETHUSDT']);
});
