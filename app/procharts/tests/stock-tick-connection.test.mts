import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { createSnapshotBatches, takeQuotedStocks } from '../features/chart/lib/stock-snapshot-batches.ts';
import {
  STOCK_STREAM_REJECTION_RETRY_MS,
  STOCK_STREAM_SUBSCRIPTION_DELAY_MS,
} from '../features/chart/lib/stock-stream-connection.ts';
import { STOCK_TICKS_SILENCE_MS, connectStockTicks } from '../features/chart/lib/stock-tick-connection.ts';
import { MAX_TICK_SYMBOLS, type StockTick } from '../lib/stock-ticks.ts';

interface Relay {
  url: string;
  authorization: string | null;
  signal: AbortSignal;
  send: (text: string) => void;
  end: () => void;
}

const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

const start = (context: TestContext, statuses: number[] = []) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  context.mock.method(Math, 'random', () => 0);
  const relays: Relay[] = [];
  context.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (created) => void (controller = created) });
    const encoder = new TextEncoder();
    init.signal!.addEventListener('abort', () => controller.error(new Error('aborted')));
    relays.push({
      url,
      authorization: new Headers(init.headers).get('authorization'),
      signal: init.signal!,
      send: (text) => controller.enqueue(encoder.encode(text)),
      end: () => controller.close(),
    });
    const status = statuses.shift() ?? 200;
    return new Response(status === 200 ? body : null, { status });
  });
  const ticks: StockTick[] = [];
  const connection = connectStockTicks({
    symbols: ['AAPL', 'BRK.B'],
    getAccessToken: async (options) => (options?.forceRefresh ? 'renewed' : 'token'),
    onTick: (tick) => ticks.push(tick),
    retryState: { retryAfter: 0 },
  });
  const wait = async (ms: number) => {
    context.mock.timers.tick(ms);
    await settle();
  };
  return { relays, ticks, connection, wait };
};

const TICK = { symbol: 'AAPL', price: 187.42, time: 1_799_161_200_000, session: 'regular' } as const;

test('sends the account token and reads events split across chunks', async (context) => {
  const { relays, ticks, connection, wait } = start(context);
  await wait(STOCK_STREAM_SUBSCRIPTION_DELAY_MS);
  assert.equal(relays[0]!.url, '/api/stocks/ticks?symbols=AAPL%2CBRK.B');
  assert.equal(relays[0]!.authorization, 'Bearer token');
  const event = `data: ${JSON.stringify({ ticks: [TICK, { symbol: 'AAPL', price: 'x' }, null] })}\n\n`;
  relays[0]!.send(`: heartbeat\n\ndata: broken\n\n${event.slice(0, 30)}`);
  await settle();
  assert.deepEqual(ticks, []);
  relays[0]!.send(event.slice(30));
  await settle();
  assert.deepEqual(ticks, [TICK]);

  connection.close();
  assert.equal(relays[0]!.signal.aborted, true);
  await wait(10 * STOCK_STREAM_REJECTION_RETRY_MS);
  assert.equal(relays.length, 1);
});

test('an expired token is renewed once; a refusal waits a minute', async (context) => {
  const { relays, connection, wait } = start(context, [401, 401]);
  await wait(STOCK_STREAM_SUBSCRIPTION_DELAY_MS);
  assert.deepEqual(
    relays.map(({ authorization }) => authorization),
    ['Bearer token', 'Bearer renewed'],
  );
  await wait(STOCK_STREAM_REJECTION_RETRY_MS - 1);
  assert.equal(relays.length, 2);
  await wait(1);
  assert.equal(relays.length, 3);
  connection.close();
});

test('a finished or silent connection is opened again', async (context) => {
  const { relays, connection, wait } = start(context);
  await wait(STOCK_STREAM_SUBSCRIPTION_DELAY_MS);
  relays[0]!.end();
  await settle();
  await wait(1_000);
  assert.equal(relays.length, 2);

  await wait(STOCK_TICKS_SILENCE_MS - 1);
  relays[1]!.send(': heartbeat\n\n');
  await settle();
  await wait(STOCK_TICKS_SILENCE_MS - 1);
  assert.equal(relays[1]!.signal.aborted, false);
  await wait(1);
  assert.equal(relays[1]!.signal.aborted, true);
  await wait(1_000);
  assert.equal(relays.length, 3);
  connection.close();
});

test('every streamed stock is polled, in batches the snapshot route answers whole', () => {
  const list = (length: number) => Array.from({ length }, (_, index) => `STOCK:S${index}`);
  assert.deepEqual(createSnapshotBatches(takeQuotedStocks([])), []);
  assert.deepEqual(
    createSnapshotBatches(takeQuotedStocks(list(51))).map(({ length }) => length),
    [50, 1],
  );
  const quoted = takeQuotedStocks([...list(260), 'STOCK:S0']);
  assert.equal(quoted.length, MAX_TICK_SYMBOLS);
  assert.deepEqual(createSnapshotBatches(quoted).flat(), quoted);
});
