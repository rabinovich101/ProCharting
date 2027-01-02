import assert from 'node:assert/strict';
import { after, test, type TestContext } from 'node:test';

import {
  createSnapshotBatches,
  startSnapshotPolls,
} from '../features/chart/lib/stock-snapshot-batches.ts';

/**
 * How hard the watchlist's polls work Yahoo: the real poll schedule in front of the real snapshots
 * route, over a fake provider with a delay, on a virtual clock. The figures are the ones
 * docs/architecture/quotes-and-symbols.md states.
 */
const originalFetch = globalThis.fetch;
const originalRedisUrl = process.env.REDIS_URL;
delete process.env.REDIS_URL;
after(() => {
  globalThis.fetch = originalFetch;
  if (originalRedisUrl !== undefined) process.env.REDIS_URL = originalRedisUrl;
});

const CACHE_MS = 15_000;
/** One step of the virtual clock; a request can land a step after the poll that caused it. */
const STEP_MS = 500;
const MINUTE_MS = 60_000;
const START = Date.parse('2027-01-05T15:00:00Z');

interface Provider {
  delayMs: number;
  isFailing: boolean;
  isExtended: boolean;
}

let nextPrefix = 0;
/** Different symbols every time: the route remembers the last test's. */
const createSymbols = (count: number) => {
  const prefix = String.fromCharCode(65 + nextPrefix);
  nextPrefix += 1;
  return Array.from({ length: count }, (_, index) => `${prefix}${index}`);
};

const createHarness = async (context: TestContext, options: Partial<Provider> = {}) => {
  const provider: Provider = { delayMs: 300, isFailing: false, isExtended: false, ...options };
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  const requests: Array<{ symbol: string; at: number; isQuote: boolean }> = [];
  const openBySymbol = new Map<string, number>();
  let mostOpenPerSymbol = 0;
  let openCount = 0;
  let mostOpen = 0;
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    requests.push({
      symbol: url.pathname.split('/').pop()!,
      at: Date.now(),
      isQuote: url.searchParams.get('includePrePost') !== 'true',
    });
    const open = (openBySymbol.get(url.pathname) ?? 0) + 1;
    openBySymbol.set(url.pathname, open);
    mostOpenPerSymbol = Math.max(mostOpenPerSymbol, open);
    openCount += 1;
    mostOpen = Math.max(mostOpen, openCount);
    await new Promise((resolve) => setTimeout(resolve, provider.delayMs));
    openCount -= 1;
    openBySymbol.set(url.pathname, openBySymbol.get(url.pathname)! - 1);
    if (provider.isFailing) throw new DOMException('timed out', 'TimeoutError');
    const seconds = Date.now() / 1_000;
    const current = { start: seconds - 3_600, end: seconds + 3_600 };
    const later = { start: seconds + 7_200, end: seconds + 10_800 };
    const closes = [99, 100];
    return Response.json({
      chart: {
        result: [
          {
            meta: {
              regularMarketPrice: 100,
              previousClose: 95,
              regularMarketTime: seconds,
              instrumentType: 'EQUITY',
              currentTradingPeriod: provider.isExtended
                ? { pre: current, regular: later }
                : { regular: current },
            },
            timestamp: [seconds - 3_000, seconds - 1],
            indicators: {
              quote: [{ open: closes, high: closes, low: closes, close: closes, volume: [1, 1] }],
            },
          },
        ],
      },
    });
  }) as typeof fetch;
  const { GET } = await import('../app/api/stocks/snapshots/route.ts');

  return {
    requests,
    mostOpenPerSymbol: () => mostOpenPerSymbol,
    mostOpen: () => mostOpen,
    /** Polls one list as the watchlist does; the returned function stops it. */
    poll: (symbols: string[]) =>
      startSnapshotPolls({
        batches: createSnapshotBatches(symbols),
        load: async (batch) => {
          const query = `symbols=${batch.join(',')}${provider.isExtended ? '&extended=1' : ''}`;
          await GET(new Request(`http://localhost/api/stocks/snapshots?${query}`));
        },
        onSettled: () => {},
      }),
    wait: async (ms: number) => {
      for (let elapsed = 0; elapsed < ms; elapsed += STEP_MS) {
        context.mock.timers.tick(STEP_MS);
        for (let turn = 0; turn < 12; turn += 1) {
          await new Promise((resolve) => setImmediate(resolve));
        }
      }
    },
    perMinute: () => {
      const counts: number[] = [];
      for (const { at } of requests) {
        const minute = Math.floor((at - START) / MINUTE_MS);
        counts[minute] = (counts[minute] ?? 0) + 1;
      }
      return counts;
    },
    /** The most quote requests about one symbol in any 15s. */
    worstPerSymbol: () => {
      const quotes = requests.filter(({ isQuote }) => isQuote);
      return Math.max(
        ...Array.from(Map.groupBy(quotes, ({ symbol }) => symbol).values(), (own) =>
          Math.max(
            ...own.map(
              ({ at }) =>
                own.filter((other) => other.at >= at && other.at < at + CACHE_MS - STEP_MS).length,
            ),
          ),
        ),
      );
    },
  };
};

test('the documented load of one list, in and outside regular hours', async (context) => {
  for (const [count, isExtended, expected] of [
    [50, false, [400, 400, 400]],
    [50, true, [600, 600, 600]],
    [200, false, [800, 600, 600]],
    [200, true, [1_200, 900, 900]],
  ] as const) {
    const { poll, wait, perMinute, worstPerSymbol } = await createHarness(context, { isExtended });
    const stop = poll(createSymbols(count));
    await wait(3 * MINUTE_MS - 1_000);
    stop();
    assert.deepEqual(perMinute(), expected, `${count} stocks, extended ${isExtended}`);
    assert.equal(worstPerSymbol(), 2);
    context.mock.timers.reset();
  }
});

test('slow and failing answers do not pile up', async (context) => {
  for (const [delayMs, isFailing, perSymbol] of [
    [3_900, false, 2],
    [20_000, false, 2],
    // Each of the two charts gets a second attempt after a timeout.
    [4_000, true, 4],
  ] as const) {
    const { poll, wait, perMinute, worstPerSymbol, mostOpenPerSymbol } = await createHarness(
      context,
      { delayMs, isFailing },
    );
    const stop = poll(createSymbols(50));
    await wait(2 * MINUTE_MS);
    stop();
    assert.equal(worstPerSymbol(), perSymbol, `${delayMs}ms`);
    assert.equal(mostOpenPerSymbol(), 2, 'its two charts, never a second load beside the first');
    assert.ok(Math.max(...perMinute()) <= 50 * perSymbol * 4);
    await wait(30_000);
    context.mock.timers.reset();
  }
});

test('a long list loads one batch after another, and stops between two when it is closed', async (context) => {
  const { poll, wait, requests, mostOpen } = await createHarness(context, { delayMs: 2_000 });
  const stop = poll(createSymbols(200));
  await wait(3_000);
  stop();
  await wait(20_000);
  assert.equal(mostOpen(), 100);
  assert.equal(requests.length, 200);
});

test('editing a long list over and over asks for each stock no more often', async (context) => {
  const { poll, wait, perMinute, worstPerSymbol } = await createHarness(context, {
    isExtended: true,
  });
  let symbols = createSymbols(200);
  let stop = poll(symbols);
  for (let edit = 0; edit < 30; edit += 1) {
    await wait(1_000);
    stop();
    // The worst edit: every batch after the first stock is another request.
    symbols = symbols.slice(1);
    stop = poll(symbols);
  }
  await wait(30_000);
  stop();
  assert.equal(worstPerSymbol(), 2);
  // Two quote requests and one extended lookup per stock and 15s.
  assert.ok(Math.max(...perMinute()) <= 200 * 3 * 4);
});

test('the selected symbol and a second list of the same stocks add nothing', async (context) => {
  const { poll, wait, requests, worstPerSymbol } = await createHarness(context);
  const symbols = createSymbols(50);
  const stops = [poll(symbols), poll([...symbols].reverse()), poll([symbols[7]!])];
  await wait(MINUTE_MS - 1_000);
  for (const stop of stops) stop();
  assert.equal(worstPerSymbol(), 2);
  assert.ok(requests.length <= 400);
});
