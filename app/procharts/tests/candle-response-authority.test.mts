import assert from 'node:assert/strict';
import test from 'node:test';
import { isCandleResponseConfirmed } from '../features/chart/lib/candle-response-authority.ts';
import { fetchMarketCandleBatch } from '../features/chart/services/market-data.ts';

const installNonOverlappingExpressionFetch = (rightConfirmed: boolean) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(rawUrl, 'https://procharting.test');
    const symbol = url.searchParams.get('symbol');
    const time = symbol === 'ETHUSDT' ? 1_000 : 2_000;
    const confirmed = symbol === 'ETHUSDT' || rightConfirmed;
    return new Response(JSON.stringify([[time, '10', '11', '9', '10', '100']]), {
      headers: {
        'content-type': 'application/json',
        'x-candle-confirmed': String(confirmed),
      },
      status: 200,
    });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
};

test('stock and index responses require an explicit true authority header', () => {
  for (const venue of ['stocks', 'indices'] as const) {
    assert.equal(isCandleResponseConfirmed(venue, 'true'), true);
    assert.equal(isCandleResponseConfirmed(venue, 'false'), false);
    assert.equal(isCandleResponseConfirmed(venue, null), false);
    assert.equal(isCandleResponseConfirmed(venue, 'garbled'), false);
  }
});

test('crypto responses remain authoritative unless explicitly marked stale', () => {
  assert.equal(isCandleResponseConfirmed('binance-spot', null), true);
  assert.equal(isCandleResponseConfirmed('bybit-futures', 'true'), true);
  assert.equal(isCandleResponseConfirmed('binance-coinm', 'false'), false);
});

test('a confirmed expression with no derived overlap returns a confirmed empty batch', async () => {
  const restoreFetch = installNonOverlappingExpressionFetch(true);
  try {
    assert.deepEqual(await fetchMarketCandleBatch('ETHUSDT/SOLUSDT', '1h', { limit: 100 }), {
      candles: [],
      confirmed: true,
    });
  } finally {
    restoreFetch();
  }
});

test('an unconfirmed expression with no derived overlap preserves the reconciliation error', async () => {
  const restoreFetch = installNonOverlappingExpressionFetch(false);
  try {
    await assert.rejects(
      fetchMarketCandleBatch('ETHUSDT/SOLUSDT', '1h', { limit: 100 }),
      /No overlapping candles were available for this ratio expression/,
    );
  } finally {
    restoreFetch();
  }
});

test('a historical expression page with no derived overlap ends the history, confirmed or not', async () => {
  const restoreFetch = installNonOverlappingExpressionFetch(false);
  try {
    assert.deepEqual(
      await fetchMarketCandleBatch('ETHUSDT/SOLUSDT', '1h', { limit: 100, endTime: 5_000 }),
      { candles: [], confirmed: false },
    );
  } finally {
    restoreFetch();
  }
});

test('only a stock opening load opts into a partial current-window response', async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    requestedUrls.push(new URL(rawUrl, 'https://procharting.test'));
    return new Response(JSON.stringify([[1_000, '10', '11', '9', '10', '100']]), {
      headers: {
        'content-type': 'application/json',
        'x-candle-confirmed': 'true',
      },
      status: 200,
    });
  }) as typeof fetch;

  try {
    await fetchMarketCandleBatch('STOCK:UI', '1d', { limit: 300, openingLoad: true });
    await fetchMarketCandleBatch('STOCK:UI', '1d', {
      limit: 300,
      openingLoad: true,
      requireConfirmation: true,
    });
    await fetchMarketCandleBatch('STOCK:UI', '1d', {
      endTime: 1_000,
      limit: 300,
      openingLoad: true,
    });

    assert.equal(requestedUrls[0]?.searchParams.get('partial'), 'true');
    assert.equal(requestedUrls[1]?.searchParams.has('partial'), false);
    assert.equal(requestedUrls[2]?.searchParams.has('partial'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('an HTML gateway failure reports a stable market-data status error', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response('<html><body>Bad gateway</body></html>', {
      headers: { 'content-type': 'text/html' },
      status: 502,
    })) as typeof fetch;

  try {
    await assert.rejects(
      fetchMarketCandleBatch('STOCK:UI', '1d', { limit: 300 }),
      (error: unknown) =>
        error instanceof Error &&
        !(error instanceof SyntaxError) &&
        error.message === 'Market data request failed with 502.',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
