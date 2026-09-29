import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { runInNewContext } from 'node:vm';

import {
  CANDLE_PREFLIGHT_DEFAULT_URL,
  CANDLE_PREFLIGHT_GLOBAL,
  CANDLE_PREFLIGHT_MAX_AGE_MS,
  CANDLE_PREFLIGHT_STORAGE_KEY,
  buildCandlePreflightScript,
  isReplayableCandlePreflightUrl,
  recordCandlePreflightUrl,
  takeCandlePreflightResponse,
  type CandlePreflight,
} from '../features/chart/lib/candle-preflight.ts';
import { fetchMarketCandleBatch } from '../features/chart/services/market-data.ts';

const createStorage = () => {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
    entries,
  };
};

const installWindow = () => {
  const localStorage = createStorage();
  const fakeWindow = { localStorage } as unknown as Window & typeof globalThis;
  (globalThis as { window?: unknown }).window = fakeWindow;
  return { fakeWindow: fakeWindow as unknown as Record<string, unknown>, localStorage };
};

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

test('only same-origin absolute paths are replayable', () => {
  assert.equal(isReplayableCandlePreflightUrl('/api/binance?symbol=BTCUSDT'), true);

  // A poisoned localStorage value must not be able to send the opening request
  // to another origin, so protocol-relative and absolute URLs are refused.
  assert.equal(isReplayableCandlePreflightUrl('//evil.example/api'), false);
  assert.equal(isReplayableCandlePreflightUrl('https://evil.example/api'), false);
  assert.equal(isReplayableCandlePreflightUrl('/'), false);
  assert.equal(isReplayableCandlePreflightUrl(''), false);
  assert.equal(isReplayableCandlePreflightUrl(`/${'x'.repeat(2_048)}`), false);
  assert.equal(isReplayableCandlePreflightUrl(null), false);
});

test('recording stores the opening URL and skips redundant writes', () => {
  const { localStorage } = installWindow();
  let writes = 0;
  const setItem = localStorage.setItem;
  localStorage.setItem = (key: string, value: string) => {
    writes += 1;
    setItem(key, value);
  };

  recordCandlePreflightUrl('/api/binance?symbol=BTCUSDT&interval=1d&limit=300');
  recordCandlePreflightUrl('/api/binance?symbol=BTCUSDT&interval=1d&limit=300');
  assert.equal(writes, 1);
  assert.equal(
    localStorage.getItem(CANDLE_PREFLIGHT_STORAGE_KEY),
    '/api/binance?symbol=BTCUSDT&interval=1d&limit=300',
  );

  recordCandlePreflightUrl('/api/bybit?symbol=ETHUSDT&interval=1h&limit=300');
  assert.equal(writes, 2);

  // An off-origin value is never persisted, so it can never be replayed.
  recordCandlePreflightUrl('//evil.example/api');
  assert.equal(
    localStorage.getItem(CANDLE_PREFLIGHT_STORAGE_KEY),
    '/api/bybit?symbol=ETHUSDT&interval=1h&limit=300',
  );
});

test('adoption is byte-exact, single-use, and expires', async () => {
  const { fakeWindow } = installWindow();
  const url = '/api/binance?symbol=BTCUSDT&interval=1d&limit=300';
  const response = { ok: true, status: 200, confirmed: null, payload: [] };
  const install = (startedAt: number) => {
    fakeWindow[CANDLE_PREFLIGHT_GLOBAL] = {
      url,
      startedAt,
      result: Promise.resolve(response),
    };
  };

  install(1_000);
  const claimed = takeCandlePreflightResponse(url, 1_200);
  assert.equal(await claimed, response);

  // Single-use: a Strict-Mode replay or a second pane takes the network path.
  assert.equal(takeCandlePreflightResponse(url, 1_200), null);

  // A different limit, symbol or timeframe changes the URL, so the preflight never
  // answers a request it was not issued for -- and is left for the one it was. On a
  // reload the default pane's request runs first and is aborted a render later.
  install(1_000);
  assert.equal(takeCandlePreflightResponse(`${url}&extra=1`, 1_200), null);
  assert.equal(
    await takeCandlePreflightResponse(url, 1_200),
    response,
    'a mismatch does not consume it',
  );
  assert.equal(takeCandlePreflightResponse(url, 1_200), null);

  // Beyond the ceiling the tail is worth refetching.
  install(1_000);
  assert.equal(takeCandlePreflightResponse(url, 1_000 + CANDLE_PREFLIGHT_MAX_AGE_MS + 1), null);

  // A clock that moved backwards must not resurrect an expired preflight.
  install(5_000);
  assert.equal(takeCandlePreflightResponse(url, 4_000), null);

  assert.equal(takeCandlePreflightResponse(url), null, 'no global installed');
});

test('an opening read from the network drops a preflight this page never claimed', async () => {
  const { fakeWindow, localStorage } = installWindow();
  const originalFetch = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    requested.push(String(input));
    return new Response(JSON.stringify([[1_000, 10, 11, 9, 10, 100]]), {
      headers: { 'x-candle-confirmed': 'true' },
    });
  }) as typeof fetch;
  try {
    // Learn the exact opening URL for AAOI the way the transport records it.
    await fetchMarketCandleBatch('STOCK:AAOI', '1d', { limit: 300, openingLoad: true });
    const aaoiUrl = localStorage.getItem(CANDLE_PREFLIGHT_STORAGE_KEY)!;
    requested.length = 0;

    // A page opened on ZUMZ, with AAOI's request replayed from storage at parse time.
    fakeWindow[CANDLE_PREFLIGHT_GLOBAL] = {
      url: aaoiUrl,
      startedAt: Date.now(),
      result: Promise.resolve({ ok: true, status: 200, confirmed: 'false', payload: [] }),
    };
    await fetchMarketCandleBatch('STOCK:ZUMZ', '1d', { limit: 300, openingLoad: true });
    assert.equal(fakeWindow[CANDLE_PREFLIGHT_GLOBAL], undefined);

    // A later switch to AAOI fetches instead of adopting the page-load response.
    const batch = await fetchMarketCandleBatch('STOCK:AAOI', '1d', {
      limit: 300,
      openingLoad: true,
    });
    assert.deepEqual(requested.at(-1), aaoiUrl);
    assert.equal(batch.candles.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('the inline script stays same-origin and never rejects without a handler', () => {
  const source = buildCandlePreflightScript();

  assert.match(source, /^\(function\(\)\{try\{/);
  assert.match(source, /\}catch\(e\)\{\}\}\)\(\);$/);
  assert.ok(source.includes(JSON.stringify(CANDLE_PREFLIGHT_STORAGE_KEY)));
  assert.ok(source.includes(JSON.stringify(CANDLE_PREFLIGHT_GLOBAL)));
  // The same-origin guard and the terminal catch are what make an untrusted
  // storage value and a failed fetch both safe.
  assert.ok(source.includes('.catch('));
  // It must read the body, or an unclaimed preflight leaks its stream.
  assert.ok(source.includes('r.json()'));
  // Inline script text must not be able to close its own tag.
  assert.ok(!source.includes('</'));
});

type InlinePreflightOptions = {
  storedUrl?: string;
  pathname?: string;
  search?: string;
  storageThrows?: boolean;
  fallbackUrl?: string;
  fetchResponse?: () => Promise<Response>;
};

const runInlinePreflight = (options: InlinePreflightOptions = {}) => {
  const localStorage = createStorage();
  if (options.storedUrl !== undefined) {
    localStorage.setItem(CANDLE_PREFLIGHT_STORAGE_KEY, options.storedUrl);
  }
  const fakeWindow: Record<string, unknown> = { localStorage };
  const requests: string[] = [];
  const source = buildCandlePreflightScript(options.fallbackUrl);
  runInNewContext(source, {
    window: fakeWindow,
    location: { pathname: options.pathname ?? '/', search: options.search ?? '' },
    localStorage: {
      getItem: (key: string) => {
        if (options.storageThrows) throw new Error('Storage unavailable');
        return localStorage.getItem(key);
      },
    },
    Date: { now: () => 1_000 },
    fetch: (url: string) => {
      requests.push(url);
      return options.fetchResponse
        ? options.fetchResponse()
        : Promise.resolve(
            new Response(JSON.stringify([[1, 2, 3, 1, 2, 4]]), {
              headers: { 'x-candle-confirmed': '0' },
            }),
          );
    },
  });
  return {
    fakeWindow,
    requests,
    localStorage,
    source,
    preflight: fakeWindow[CANDLE_PREFLIGHT_GLOBAL] as CandlePreflight | undefined,
  };
};

test('a fresh homepage starts its default request before hydration and allows exact adoption', async () => {
  const { requests, preflight, fakeWindow, localStorage } = runInlinePreflight();
  assert.deepEqual(requests, [CANDLE_PREFLIGHT_DEFAULT_URL]);
  assert.equal(localStorage.entries.size, 0, 'only the transport records the opening request');
  assert.ok(preflight);
  assert.equal(preflight.startedAt, 1_000);
  (globalThis as { window?: unknown }).window = fakeWindow;
  const result = await takeCandlePreflightResponse(CANDLE_PREFLIGHT_DEFAULT_URL, 1_001);
  assert.ok(result && !('error' in result));
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.confirmed, '0', 'unconfirmed candle authority survives adoption');
  assert.equal(JSON.stringify(result.payload), '[[1,2,3,1,2,4]]');
  assert.equal(takeCandlePreflightResponse(CANDLE_PREFLIGHT_DEFAULT_URL, 1_002), null);
});

test('stored opening requests retain their exact URL and take priority over the default', async () => {
  const url = '/api/bybit?category=linear&symbol=ETHUSDT&interval=1h&limit=300';
  const { requests, preflight, fakeWindow } = runInlinePreflight({
    storedUrl: url,
    search: '?symbol=ETHUSDT',
  });
  assert.deepEqual(requests, [url]);
  assert.ok(preflight);
  assert.equal(preflight.url, url);
  (globalThis as { window?: unknown }).window = fakeWindow;
  // The reload order: the pane's default series asks first, then the saved one.
  assert.equal(takeCandlePreflightResponse(CANDLE_PREFLIGHT_DEFAULT_URL, 1_001), null);
  assert.equal(
    takeCandlePreflightResponse(url, 1_002),
    preflight.result,
    'the saved series still adopts its own preflight',
  );
  assert.equal(takeCandlePreflightResponse(url, 1_003), null, 'and only once');
  await preflight.result;
});

test('neither stored requests nor the fallback run outside the homepage', () => {
  for (const pathname of ['/docs', '/scanner', '/admin', '/login', '/chart']) {
    for (const storedUrl of [undefined, CANDLE_PREFLIGHT_DEFAULT_URL]) {
      const { requests, preflight } = runInlinePreflight({ pathname, storedUrl });
      assert.deepEqual(requests, [], pathname);
      assert.equal(preflight, undefined, pathname);
    }
  }
});

test('fresh deep links leave symbol, interval, and layout routing to the chart', () => {
  for (const search of [
    '?symbol=ETHUSDT',
    '?symbol=BTCUSDT',
    '?interval=1h',
    '?layout=saved-layout',
    '?symbol=',
  ]) {
    const { requests, preflight } = runInlinePreflight({ search });
    assert.deepEqual(requests, [], search);
    assert.equal(preflight, undefined, search);
  }
});

test('the default homepage can preflight when browser storage is unavailable', async () => {
  const { requests, preflight } = runInlinePreflight({ storageThrows: true });
  assert.deepEqual(requests, [CANDLE_PREFLIGHT_DEFAULT_URL]);
  assert.ok(preflight);
  await preflight.result;
  assert.deepEqual(
    runInlinePreflight({ storageThrows: true, search: '?symbol=ETHUSDT' }).requests,
    [],
  );
});

test('both URL guards reject off-origin, normalized, non-candle, and malformed URLs', () => {
  const invalidUrls = [
    '//evil.example/api',
    '/\\evil.example/api',
    'https://evil.example/api',
    '/api/binance/../admin',
    '/api/binance/%2e%2e/admin',
    '/api/binance/tickers',
    '/api/admin?symbol=BTCUSDT',
    '/api/binance?symbol=BTC\\USDT',
    '/api/binance?symbol=BTC\nUSDT',
    '/api/binance?symbol=BTCUSDT\n',
    '/api/binance\r',
    '/api/binance?symbol=BTC\rUSDT',
    '/api/binance?symbol=BTC\tUSDT',
    '/api/binance?symbol=BTC\u0000USDT',
    '/api/binance?symbol=BTC\u007fUSDT',
    '/api/binance?symbol=BTC USDT',
    '/api/binance?symbol=BTCUSDT#fragment',
    `/api/binance?${'x'.repeat(2_048)}`,
    '',
  ];
  for (const storedUrl of invalidUrls) {
    assert.equal(isReplayableCandlePreflightUrl(storedUrl), false, storedUrl);
    assert.deepEqual(runInlinePreflight({ storedUrl }).requests, [], storedUrl);
  }
  for (const path of [
    '/api/binance',
    '/api/binance/futures',
    '/api/binance/coinm',
    '/api/bybit',
    '/api/stocks',
  ]) {
    const url = `${path}?symbol=BTCUSDT&interval=1d&limit=300`;
    assert.equal(isReplayableCandlePreflightUrl(url), true, path);
    assert.deepEqual(runInlinePreflight({ storedUrl: url }).requests, [url], path);
  }
});

test('custom fallback URLs stay data inside the inline script', () => {
  const fallbackUrl =
    '/api/binance?symbol=BTCUSDT&hint=</script><script>alert(1)</script>\u2028\u2029';
  const { requests, source } = runInlinePreflight({ fallbackUrl });
  assert.ok(!source.includes('</'));
  assert.ok(!source.includes('\u2028'));
  assert.ok(!source.includes('\u2029'));
  assert.deepEqual(requests, [fallbackUrl]);
  assert.deepEqual(runInlinePreflight({ fallbackUrl: '//evil.example/api' }).requests, []);
});

test('network and JSON failures settle without an unhandled preflight rejection', async () => {
  for (const fetchResponse of [
    () => Promise.reject(new Error('Network unavailable')),
    () => Promise.resolve(new Response('invalid JSON')),
  ]) {
    const { preflight } = runInlinePreflight({ fetchResponse });
    assert.ok(preflight);
    const result = await preflight.result;
    assert.ok('error' in result && result.error);
  }
});

test('HTTP errors preserve the response for the normal transport error handling', async () => {
  const { preflight } = runInlinePreflight({
    fetchResponse: () => Promise.resolve(new Response('{"error":"Unavailable"}', { status: 503 })),
  });
  assert.ok(preflight);
  const result = await preflight.result;
  assert.ok(!('error' in result));
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.equal(result.confirmed, null);
  assert.equal(JSON.stringify(result.payload), '{"error":"Unavailable"}');
});

test('a synchronous fetch failure cannot break the inline bootstrap', () => {
  const { preflight } = runInlinePreflight({
    fetchResponse: () => {
      throw new Error('Fetch unavailable');
    },
  });
  assert.equal(preflight, undefined);
});
