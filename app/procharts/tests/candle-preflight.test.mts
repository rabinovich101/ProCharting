import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import {
  CANDLE_PREFLIGHT_GLOBAL,
  CANDLE_PREFLIGHT_MAX_AGE_MS,
  CANDLE_PREFLIGHT_STORAGE_KEY,
  buildCandlePreflightScript,
  isReplayableCandlePreflightUrl,
  recordCandlePreflightUrl,
  takeCandlePreflightResponse,
} from '../features/chart/lib/candle-preflight.ts';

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

  // A different limit, symbol or timeframe changes the URL, so the preflight is
  // discarded rather than answering a request it was not issued for.
  install(1_000);
  assert.equal(takeCandlePreflightResponse(`${url}&extra=1`, 1_200), null);
  assert.equal(takeCandlePreflightResponse(url, 1_200), null, 'a mismatch also consumes it');

  // Beyond the ceiling the tail is worth refetching.
  install(1_000);
  assert.equal(takeCandlePreflightResponse(url, 1_000 + CANDLE_PREFLIGHT_MAX_AGE_MS + 1), null);

  // A clock that moved backwards must not resurrect an expired preflight.
  install(5_000);
  assert.equal(takeCandlePreflightResponse(url, 4_000), null);

  assert.equal(takeCandlePreflightResponse(url), null, 'no global installed');
});

test('the inline script stays same-origin and never rejects without a handler', () => {
  const source = buildCandlePreflightScript();

  assert.match(source, /^\(function\(\)\{try\{/);
  assert.match(source, /\}catch\(e\)\{\}\}\)\(\);$/);
  assert.ok(source.includes(JSON.stringify(CANDLE_PREFLIGHT_STORAGE_KEY)));
  assert.ok(source.includes(JSON.stringify(CANDLE_PREFLIGHT_GLOBAL)));
  // The same-origin guard and the terminal catch are what make an untrusted
  // storage value and a failed fetch both safe.
  assert.ok(source.includes('u.charAt(0)!=="/"'));
  assert.ok(source.includes('u.charAt(1)==="/"'));
  assert.ok(source.includes('.catch('));
  // It must read the body, or an unclaimed preflight leaks its stream.
  assert.ok(source.includes('r.json()'));
  // Inline script text must not be able to close its own tag.
  assert.ok(!source.includes('</'));
});
