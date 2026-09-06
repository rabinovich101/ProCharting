import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchWatchlistQuotes } from '../features/watchlist/api/watchlist-api.ts';
import { DEFAULT_ASSETS } from '../features/watchlist/data/default-watchlist.ts';
import type { WatchlistAsset } from '../features/watchlist/types/watchlist.ts';

function asset(symbol: string): WatchlistAsset {
  const result = DEFAULT_ASSETS.find((candidate) => candidate.symbol === symbol);
  assert.ok(result);
  return result;
}

function ticker(symbol: string, lastPrice = 100) {
  return { symbol, lastPrice, priceChange: -2, priceChangePercent: -1.96 };
}

test('maps exact symbols and starts both venues in parallel', async (t) => {
  const calls: URL[] = [];
  const pending: Array<(response: Response) => void> = [];
  t.mock.method(globalThis, 'fetch', (input: string) => {
    calls.push(new URL(input));
    return new Promise<Response>((resolve) => pending.push(resolve));
  });
  const selected = ['SPX', 'DJI', 'DXY', 'NDQ', 'VIX', 'AAPL', 'SPY', 'BTCUSDT'].map(asset);
  const request = fetchWatchlistQuotes(selected, undefined, 'https://quotes.example/');
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.pathname, '/api/stocks/snapshots');
  assert.equal(calls[0]?.searchParams.get('symbols'), '^GSPC,^DJI,DX-Y.NYB,^NDX,^VIX,AAPL,SPY');
  assert.equal(calls[1]?.pathname, '/api/binance/ticker24');
  assert.equal(calls[1]?.searchParams.get('symbols'), 'BTCUSDT');
  pending[0]?.(
    Response.json({
      tickers: [
        { ...ticker('^GSPC', 5000), session: 'closed' },
        ticker('^DJI'),
        ticker('DX-Y.NYB'),
        ticker('^NDX'),
        ticker('^VIX'),
        ticker('AAPL'),
        ticker('SPY'),
      ],
    }),
  );
  pending[1]?.(Response.json({ tickers: [ticker('BTCUSDT', 90000)] }));
  const result = await request;
  assert.deepEqual(result.map(({ symbol }) => symbol), selected.map(({ symbol }) => symbol));
  assert.ok(result.every(({ quoteStatus }) => quoteStatus === 'ready'));
  assert.equal(result[0]?.price, 5000);
  assert.equal(result[0]?.marketSession, 'closed');
  assert.equal(result[0]?.source, 'Yahoo Finance via ProCharting');
  assert.equal(result[7]?.source, 'Binance via ProCharting');
  assert.ok(
    result.every(({ receivedAt, quoteTime }) => Number.isFinite(receivedAt) && quoteTime === undefined),
  );
  assert.ok(selected.every(({ price }) => price === null));
});

test('requests exact crypto pairs without substituting unsupported symbols', async (t) => {
  const requested: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const symbols = new URL(input).searchParams.get('symbols')?.split(',') ?? [];
    requested.push(...symbols);
    return Response.json({ tickers: symbols.map((symbol) => ticker(symbol)) });
  });
  const crypto = DEFAULT_ASSETS.filter(({ category }) => category === 'crypto');
  const result = await fetchWatchlistQuotes(crypto);
  assert.deepEqual(requested, [
    'BTCUSDT', 'ETHUSDT', 'BCHUSDT', 'BOMEUSDT', 'DOGEBTC',
    'DOGEUSDT', 'XRPUSDT', 'XRPBTC', 'LTCBTC', 'LTCUSDT',
  ]);
  for (const symbol of ['ATOMUSD', 'BTC.D']) {
    const unsupported = result.find((row) => row.symbol === symbol);
    assert.equal(unsupported?.quoteStatus, 'unsupported');
    assert.equal(unsupported?.price, null);
  }
});

test('partial failures retain previous quotes and receipt time as stale', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    return input.includes('/stocks/')
      ? Response.json({ tickers: [ticker('AAPL', 125)] })
      : new Response('Unavailable', { status: 502 });
  });
  const previous: WatchlistAsset = {
    ...asset('BTCUSDT'),
    price: 91000,
    change: 1200,
    changePercent: 1.3,
    quoteStatus: 'ready',
    receivedAt: 1000,
    source: 'Binance via ProCharting',
  };
  const [apple, missing, crypto] = await fetchWatchlistQuotes([
    asset('AAPL'), asset('MSFT'), previous,
  ]);
  assert.equal(apple?.quoteStatus, 'ready');
  assert.equal(apple?.price, 125);
  assert.equal(missing?.quoteStatus, 'unavailable');
  assert.equal(missing?.price, null);
  assert.deepEqual(crypto, { ...previous, quoteStatus: 'stale' });
});

test('invalid payloads and quote numbers never become prices', async (t) => {
  const invalidEntries: unknown[] = [
    null,
    {},
    { ...ticker('AAPL'), lastPrice: '100' },
    { ...ticker('AAPL'), lastPrice: 0 },
    { ...ticker('AAPL'), lastPrice: -1 },
    { ...ticker('AAPL'), lastPrice: NaN },
    { ...ticker('AAPL'), lastPrice: Infinity },
    { ...ticker('AAPL'), priceChange: undefined },
    { ...ticker('AAPL'), priceChange: Infinity },
    { ...ticker('AAPL'), priceChangePercent: '2' },
    ticker('MSFT'),
  ];
  const payloads: unknown[] = [
    null, [], {}, { tickers: {} },
    ...invalidEntries.map((entry) => ({ tickers: [entry] })),
  ];
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => payloads.shift(),
  }));
  while (payloads.length) {
    const [result] = await fetchWatchlistQuotes([asset('AAPL')]);
    assert.equal(result?.quoteStatus, 'unavailable');
    assert.equal(result?.price, null);
    assert.equal(result?.receivedAt, undefined);
  }
});

test('network and JSON failures recover on a successful retry', async (t) => {
  const previous: WatchlistAsset = {
    ...asset('AAPL'), price: 100, change: 0, changePercent: 0, quoteStatus: 'ready',
  };
  let attempt = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    attempt += 1;
    if (attempt === 1) throw new TypeError('Network request failed');
    if (attempt === 2) return new Response('not JSON');
    return Response.json({ tickers: [ticker('AAPL', 105)] });
  });
  const first = await fetchWatchlistQuotes([previous]);
  assert.equal(first[0]?.quoteStatus, 'stale');
  const second = await fetchWatchlistQuotes(first);
  assert.equal(second[0]?.quoteStatus, 'stale');
  const third = await fetchWatchlistQuotes(second);
  assert.equal(third[0]?.quoteStatus, 'ready');
  assert.equal(third[0]?.price, 105);
});

test('cancellation before starting performs no requests', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(fetchWatchlistQuotes([asset('AAPL')], controller.signal), {
    name: 'AbortError',
  });
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('caller cancellation aborts both venues and rejects', async (t) => {
  const signals: AbortSignal[] = [];
  t.mock.method(globalThis, 'fetch', (_input: string, init: RequestInit) => {
    const signal = init.signal;
    assert.ok(signal);
    signals.push(signal);
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  });
  const controller = new AbortController();
  const request = fetchWatchlistQuotes([asset('AAPL'), asset('BTCUSDT')], controller.signal);
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
  assert.equal(signals.length, 2);
  assert.ok(signals.every(({ aborted }) => aborted));
});

test('venue timeout resolves missing quotes as unavailable and aborts the request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let requestSignal: AbortSignal | null | undefined;
  t.mock.method(globalThis, 'fetch', (_input: string, init: RequestInit) => {
    requestSignal = init.signal;
    return new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
    });
  });
  const request = fetchWatchlistQuotes([asset('AAPL')]);
  t.mock.timers.tick(12_000);
  assert.equal((await request)[0]?.quoteStatus, 'unavailable');
  assert.equal(requestSignal?.aborted, true);
});

test('skips empty or unsupported collections and supports relative web URLs', async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    calls.push(input);
    return Response.json({ tickers: [] });
  });
  assert.deepEqual(await fetchWatchlistQuotes([]), []);
  assert.equal((await fetchWatchlistQuotes([asset('ATOMUSD')]))[0]?.quoteStatus, 'unsupported');
  assert.equal(calls.length, 0);
  await fetchWatchlistQuotes([asset('AAPL')], undefined, '');
  assert.deepEqual(calls, ['/api/stocks/snapshots?symbols=AAPL']);
});

test('deduplicates request symbols while preserving duplicate display rows', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    assert.equal(new URL(input).searchParams.get('symbols'), 'AAPL');
    return Response.json({ tickers: [ticker('AAPL')] });
  });
  const result = await fetchWatchlistQuotes([
    asset('AAPL'), { ...asset('AAPL'), name: 'Another row' },
  ]);
  assert.equal(result.length, 2);
  assert.ok(result.every(({ quoteStatus }) => quoteStatus === 'ready'));
  assert.equal(result[1]?.name, 'Another row');
});

test('unknown index symbols are unsupported, including inherited object keys', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch');
  const result = await fetchWatchlistQuotes([
    { ...asset('SPX'), symbol: 'UNKNOWN' },
    { ...asset('SPX'), symbol: 'toString' },
  ]);
  assert.ok(result.every(({ quoteStatus }) => quoteStatus === 'unsupported'));
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('uses the public backend by default and accepts the public Expo URL override', async (t) => {
  const originalUrl = process.env.EXPO_PUBLIC_API_URL;
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    calls.push(input);
    return Response.json({ tickers: [] });
  });
  try {
    delete process.env.EXPO_PUBLIC_API_URL;
    await fetchWatchlistQuotes([asset('AAPL')]);
    process.env.EXPO_PUBLIC_API_URL = 'https://custom.example/';
    await fetchWatchlistQuotes([asset('AAPL')]);
    assert.deepEqual(calls, [
      'https://procharts.thefiscalwire.com/api/stocks/snapshots?symbols=AAPL',
      'https://custom.example/api/stocks/snapshots?symbols=AAPL',
    ]);
  } finally {
    if (originalUrl === undefined) delete process.env.EXPO_PUBLIC_API_URL;
    else process.env.EXPO_PUBLIC_API_URL = originalUrl;
  }
});
