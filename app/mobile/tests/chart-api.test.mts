import assert from 'node:assert/strict';
import test from 'node:test';
import { ChartRequestError, fetchCandles } from '../features/chart/api/chart-api.ts';

const stocksRequest = { venue: 'stocks', symbol: 'AAPL', interval: '1d', limit: 66 } as const;
const binanceRequest = {
  venue: 'binance',
  symbol: 'BTCUSDT',
  interval: '1d',
  limit: 3,
} as const;

test('asks the stocks history endpoint for one symbol and interval', async (t) => {
  const calls: URL[] = [];
  t.mock.method(globalThis, 'fetch', (input: string) => {
    calls.push(new URL(input));
    return Promise.resolve(Response.json([[1, 2, 3, 1, 2.5, 100]]));
  });
  const candles = await fetchCandles(stocksRequest, undefined, 'https://history.example/');
  assert.equal(calls[0]?.pathname, '/api/stocks');
  assert.equal(calls[0]?.searchParams.get('symbol'), 'AAPL');
  assert.equal(calls[0]?.searchParams.get('interval'), '1d');
  assert.equal(calls[0]?.searchParams.get('limit'), '66');
  assert.deepEqual(candles, [{ time: 1, open: 2, high: 3, low: 1, close: 2.5 }]);
});

test("reads Binance's string OHLC and ignores the fields past the close", async (t) => {
  t.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(
      Response.json([
        [
          1_789_257_600_000,
          '77278.73000000',
          '77450.00000000',
          '76500.00000000',
          '76842.01000000',
          '6959.68366000',
          1_789_343_999_999,
          '536092213.40143950',
        ],
      ]),
    ),
  );
  const candles = await fetchCandles(binanceRequest, undefined, 'https://history.example');
  assert.deepEqual(candles, [
    {
      time: 1_789_257_600_000,
      open: 77_278.73,
      high: 77_450,
      low: 76_500,
      close: 76_842.01,
    },
  ]);
});

test('drops malformed candles instead of drawing them at zero', async (t) => {
  t.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(
      Response.json([
        [1, 2, 3, 1, 2.5],
        [2, 2, 3, 1],
        [3, 'x', 3, 1, 2],
        [4, 2, 3, 1, null],
        [5, 0, 3, 1, 2],
        [0, 2, 3, 1, 2],
        [6, 2, 1, 3, 2],
        'not a candle',
        [7, 4, 5, 3, 4.5],
      ]),
    ),
  );
  const candles = await fetchCandles(stocksRequest, undefined, 'https://history.example');
  assert.deepEqual(
    candles.map((candle) => candle.time),
    [1, 7],
  );
});

test('sorts the series oldest first, whatever order it arrived in', async (t) => {
  t.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(
      Response.json([
        [30, 2, 3, 1, 2],
        [10, 2, 3, 1, 2],
        [20, 2, 3, 1, 2],
      ]),
    ),
  );
  const candles = await fetchCandles(stocksRequest, undefined, 'https://history.example');
  assert.deepEqual(
    candles.map((candle) => candle.time),
    [10, 20, 30],
  );
});

test('an empty series is a success with nothing to draw, not an error', async (t) => {
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(Response.json([])));
  assert.deepEqual(await fetchCandles(stocksRequest, undefined, 'https://history.example'), []);
});

test('a refused, malformed or failed request raises ChartRequestError', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(new Response('nope', { status: 502 })),
  );
  await assert.rejects(
    fetchCandles(stocksRequest, undefined, 'https://history.example'),
    ChartRequestError,
  );

  fetchMock.mock.mockImplementation(() => Promise.resolve(Response.json({ tickers: [] })));
  await assert.rejects(
    fetchCandles(stocksRequest, undefined, 'https://history.example'),
    ChartRequestError,
  );

  fetchMock.mock.mockImplementation(() => Promise.reject(new TypeError('offline')));
  await assert.rejects(
    fetchCandles(stocksRequest, undefined, 'https://history.example'),
    ChartRequestError,
  );
});

test('a cancelled request aborts rather than reporting a chart failure', async (t) => {
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', (_input: string, init: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    });
  });
  const request = fetchCandles(stocksRequest, controller.signal, 'https://history.example');
  controller.abort();
  await assert.rejects(request, (error: Error) => error.name === 'AbortError');

  // Already-cancelled callers never reach the network at all.
  await assert.rejects(
    fetchCandles(stocksRequest, controller.signal, 'https://history.example'),
    (error: Error) => error.name === 'AbortError',
  );
});
