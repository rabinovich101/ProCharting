import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  createSnapshotBatches,
  startSnapshotPolls,
  takeQuotedStocks,
} from '../features/chart/lib/stock-snapshot-batches.ts';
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

const start = (
  context: TestContext,
  statuses: number[] = [],
  retryState: { retryAfter: number } = { retryAfter: 0 },
) => {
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
  const connect = () =>
    connectStockTicks({
      symbols: ['AAPL', 'BRK.B'],
      getAccessToken: async (options) => (options?.forceRefresh ? 'renewed' : 'token'),
      onTick: (tick) => ticks.push(tick),
      retryState,
    });
  const connection = connect();
  const wait = async (ms: number) => {
    context.mock.timers.tick(ms);
    await settle();
  };
  return { relays, ticks, connection, connect, wait };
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

test('an edit of the list does not skip the wait after a refusal', async (context) => {
  const { relays, connection, connect, wait } = start(context, [503]);
  await wait(STOCK_STREAM_SUBSCRIPTION_DELAY_MS);
  assert.equal(relays.length, 1);
  connection.close();
  const edited = connect();
  await wait(STOCK_STREAM_REJECTION_RETRY_MS - 1);
  assert.equal(relays.length, 1);
  await wait(1);
  assert.equal(relays.length, 2);
  edited.close();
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

/** Snapshot polls on a hand-driven clock and tab. */
const startPolls = (context: TestContext, batchCount: number, hanging: number[] = []) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const startedAt = Date.now();
  const loads: Array<[batch: number, second: number]> = [];
  let settledAt: number | null = null;
  let hidden = false;
  let onVisibilityChange = () => {};
  const batches = Array.from({ length: batchCount }, (_, index) => [String(index)]);
  const readSecond = () => (Date.now() - startedAt) / 1_000;
  const stop = startSnapshotPolls({
    batches,
    load: ([batch]) => {
      loads.push([Number(batch), readSecond()]);
      return hanging.includes(loads.length) ? new Promise(() => {}) : Promise.resolve();
    },
    onSettled: () => {
      assert.equal(settledAt, null, 'settled once');
      settledAt = readSecond();
    },
    intervalDeps: {
      visibility: {
        isHidden: () => hidden,
        subscribe: (listener) => {
          onVisibilityChange = listener;
          return () => {};
        },
      },
    },
  });
  return {
    loads,
    stop,
    settledAt: () => settledAt,
    setHidden: (next: boolean) => {
      hidden = next;
      onVisibilityChange();
    },
    wait: async (seconds: number) => {
      for (let second = 0; second < seconds; second += 1) {
        await settle();
        context.mock.timers.tick(1_000);
      }
      await settle();
    },
  };
};

test('up to two batches are polled every 5s in turn, more every 10s', async (context) => {
  for (const [batchCount, expected] of [
    [1, [[0, 0], [0, 5], [0, 10], [0, 15], [0, 20]]],
    [2, [[0, 0], [1, 0], [0, 5], [1, 10], [0, 15], [1, 20]]],
    [4, [[0, 0], [1, 0], [2, 0], [3, 0], [0, 10], [1, 20]]],
  ] as const) {
    const { loads, stop, settledAt, wait } = startPolls(context, batchCount);
    await wait(20);
    stop();
    await wait(20);
    assert.deepEqual(loads, expected);
    assert.equal(settledAt(), 0);
    context.mock.timers.reset();
  }
});

test('back from a hidden tab every batch is loaded, not only the one in turn', async (context) => {
  const { loads, stop, setHidden, wait } = startPolls(context, 4);
  await wait(10);
  setHidden(true);
  await wait(3_600);
  assert.equal(loads.length, 5);
  setHidden(false);
  await wait(1);
  assert.deepEqual(loads.slice(5).map(([batch]) => batch), [0, 1, 2, 3]);
  stop();
});

test('an absence shorter than a round still loads every batch', async (context) => {
  const { loads, stop, setHidden, wait } = startPolls(context, 4);
  await wait(31);
  const before = loads.length;
  setHidden(true);
  await wait(25);
  setHidden(false);
  await wait(1);
  assert.deepEqual(loads.slice(before).map(([batch]) => batch), [0, 1, 2, 3]);
  stop();
});

test('a first request that never answers does not hold the skeletons', async (context) => {
  const { stop, settledAt, wait } = startPolls(context, 1, [1]);
  await wait(4);
  assert.equal(settledAt(), null);
  await wait(1);
  assert.equal(settledAt(), 5);
  stop();
});
