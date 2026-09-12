import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  connectStockStream,
  STOCK_STREAM_REJECTION_RETRY_MS,
  STOCK_STREAM_SUBSCRIPTION_DELAY_MS,
} from '../features/chart/lib/stock-stream-connection.ts';

test('stock stream coalesces changes, recovers after rejection, and disposes retries', (t) => {
  const sources: FakeSource[] = [];
  class FakeSource {
    static CLOSED = 2;
    readyState = 0;
    onmessage: ((event: MessageEvent<string>) => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    readonly url: string;
    constructor(url: string) {
      this.url = url;
      sources.push(this);
    }
    close() {
      this.closed = true;
      this.readyState = 2;
    }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'EventSource');
  Object.defineProperty(globalThis, 'EventSource', { configurable: true, value: FakeSource });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'EventSource', original);
    else Reflect.deleteProperty(globalThis, 'EventSource');
  });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  t.mock.method(Math, 'random', () => 0);
  let errors = 0;
  const messages: string[] = [];
  const options = {
    retryState: { retryAfter: 0 },
    onMessage: (event: MessageEvent<string>) => messages.push(event.data),
    onError: () => {
      errors += 1;
    },
  };

  for (let i = 0; i < 32; i += 1) {
    const pending = connectStockStream({ ...options, url: `/stream?series=${i}` });
    t.mock.timers.tick(100);
    pending.close();
  }
  assert.equal(sources.length, 0, 'intermediate edits must not consume stream admissions');
  const connection = connectStockStream({ ...options, url: '/stream?series=MSFT|1h' });
  t.mock.timers.tick(STOCK_STREAM_SUBSCRIPTION_DELAY_MS);
  assert.equal(sources.length, 1);
  assert.equal(sources[0].url, '/stream?series=MSFT|1h');

  sources[0].readyState = FakeSource.CLOSED;
  sources[0].onerror?.();
  assert.equal(errors, 1);
  assert.equal(sources[0].closed, true);
  t.mock.timers.tick(STOCK_STREAM_REJECTION_RETRY_MS - 1);
  assert.equal(sources.length, 1, 'honor the admission cooldown');
  t.mock.timers.tick(1);
  assert.equal(sources.length, 2, 'recreate a permanently CLOSED native EventSource');
  sources[0].onmessage?.({ data: 'obsolete' } as MessageEvent<string>);
  sources[1].onmessage?.({ data: 'recovered' } as MessageEvent<string>);
  assert.deepEqual(messages, ['recovered']);

  sources[1].readyState = 0;
  sources[1].onerror?.();
  t.mock.timers.tick(999);
  assert.equal(sources.length, 2);
  t.mock.timers.tick(1);
  assert.equal(sources.length, 3);
  sources[2].onerror?.();
  t.mock.timers.tick(1_999);
  assert.equal(sources.length, 3, 'network errors must back off');
  t.mock.timers.tick(1);
  assert.equal(sources.length, 4);
  sources[3].onerror?.();
  connection.close();
  t.mock.timers.tick(120_000);
  assert.equal(sources.length, 4, 'disposal cancels a pending reconnect');
  assert.ok(sources.every((source) => source.closed));
  sources[3].onmessage?.({ data: 'disposed' } as MessageEvent<string>);
  sources[3].onerror?.();
  assert.deepEqual(messages, ['recovered']);
  assert.equal(errors, 4);
});

test('a rejected stream preserves its cooldown across subscription replacements and recovers the final URL', (t) => {
  const sources: FakeSource[] = [];
  class FakeSource {
    static CLOSED = 2;
    readyState = 0;
    onmessage: ((event: MessageEvent<string>) => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    readonly url: string;
    constructor(url: string) {
      this.url = url;
      sources.push(this);
    }
    close() {
      this.closed = true;
      this.readyState = FakeSource.CLOSED;
    }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'EventSource');
  Object.defineProperty(globalThis, 'EventSource', { configurable: true, value: FakeSource });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'EventSource', original);
    else Reflect.deleteProperty(globalThis, 'EventSource');
  });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  t.mock.method(Math, 'random', () => 0);
  const messages: string[] = [];
  const options = {
    retryState: { retryAfter: 0 },
    onMessage: (event: MessageEvent<string>) => messages.push(event.data),
    onError: () => {},
  };
  const initial = connectStockStream({ ...options, url: '/stream?series=AAPL|1m' });
  t.mock.timers.tick(STOCK_STREAM_SUBSCRIPTION_DELAY_MS);
  assert.equal(sources.length, 1);
  sources[0].readyState = FakeSource.CLOSED;
  sources[0].onerror?.();
  initial.close();

  const intermediate = connectStockStream({ ...options, url: '/stream?series=NVDA|1d' });
  t.mock.timers.tick(STOCK_STREAM_SUBSCRIPTION_DELAY_MS);
  assert.equal(sources.length, 1, 'a new subscription cannot bypass the rejection cooldown');
  intermediate.close();
  const final = connectStockStream({ ...options, url: '/stream?series=MSFT|1h' });
  t.after(() => final.close());
  t.mock.timers.tick(STOCK_STREAM_REJECTION_RETRY_MS - STOCK_STREAM_SUBSCRIPTION_DELAY_MS - 1);
  assert.equal(
    sources.length,
    1,
    'neither disposed nor final subscriptions open before admission recovers',
  );
  t.mock.timers.tick(1);
  assert.equal(sources.length, 2);
  assert.equal(sources[1].url, '/stream?series=MSFT|1h');
  sources[0].onmessage?.({ data: 'obsolete' } as MessageEvent<string>);
  sources[1].onmessage?.({ data: 'recovered-final-series' } as MessageEvent<string>);
  assert.deepEqual(messages, ['recovered-final-series']);
  final.close();
  t.mock.timers.tick(120_000);
  assert.equal(sources.length, 2, 'cleanup cancels every obsolete timer');
});
