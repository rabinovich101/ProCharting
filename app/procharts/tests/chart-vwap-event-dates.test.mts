import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

import {
  fetchVwapEventDates,
  syncVwapEventDates,
  VWAP_EVENT_DATES_REFRESH_MS,
  VWAP_EVENT_DATES_RETRY_DELAYS_MS,
  type VwapEventDatesCache,
} from '../features/chart/lib/use-vwap-event-dates.ts';

const withFetch = async (
  respond: (url: string, callIndex: number, signal?: AbortSignal) => Response | Promise<Response>,
  run: (requested: string[]) => Promise<void>,
): Promise<void> => {
  const original = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requested.push(url);
    return respond(url, requested.length - 1, init?.signal ?? undefined);
  }) as typeof fetch;
  try {
    await run(requested);
  } finally {
    globalThis.fetch = original;
  }
};

const NVDA_EVENTS = {
  symbol: 'STOCK:NVDA',
  timeZone: 'America/New_York',
  earnings: ['2025-08-27', '2025-11-19'],
  dividends: ['2025-09-11'],
  splits: [],
};
/** SEC EDGAR failed with nothing cached: a 200 with empty earnings, named in `unavailable`. */
const NVDA_WITHOUT_EARNINGS = { ...NVDA_EVENTS, earnings: [], unavailable: ['earnings'] };

/** Lets the mocked fetch, its body and the sync's Promise.all settle. */
const settle = async () => {
  for (let round = 0; round < 10; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

const createCache = (): VwapEventDatesCache => ({ complete: {}, latest: {}, requestedAt: {} });

test('event dates come from /api/stocks/events for the chart symbol', async () => {
  await withFetch(
    () => Response.json(NVDA_EVENTS),
    async (requested) => {
      const answer = await fetchVwapEventDates('STOCK:NVDA', new AbortController().signal);
      assert.deepEqual(requested, ['/api/stocks/events?symbol=STOCK%3ANVDA']);
      assert.deepEqual(answer, {
        dates: { earnings: ['2025-08-27', '2025-11-19'], dividends: ['2025-09-11'], splits: [] },
        isComplete: true,
      });
    },
  );
});

test('a 200 that names an unavailable list is incomplete', async () => {
  await withFetch(
    () => Response.json(NVDA_WITHOUT_EARNINGS),
    async () => {
      assert.deepEqual(await fetchVwapEventDates('STOCK:NVDA', new AbortController().signal), {
        dates: { earnings: [], dividends: ['2025-09-11'], splits: [] },
        isComplete: false,
      });
    },
  );
  await withFetch(
    () => Response.json({ ...NVDA_EVENTS, unavailable: [] }),
    async () => {
      const answer = await fetchVwapEventDates('STOCK:NVDA', new AbortController().signal);
      assert.equal(answer.isComplete, true, 'an empty `unavailable` list is complete');
    },
  );
});

test('malformed entries and missing lists are dropped, never thrown', async () => {
  await withFetch(
    () => Response.json({ earnings: ['2025-08-27', 20250827, '27/08/2025', null], dividends: 'x' }),
    async () => {
      assert.deepEqual(await fetchVwapEventDates('STOCK:NVDA', new AbortController().signal), {
        dates: { earnings: ['2025-08-27'], dividends: [], splits: [] },
        isComplete: true,
      });
    },
  );
  await withFetch(
    () => Response.json(null),
    async () => {
      assert.deepEqual(await fetchVwapEventDates('STOCK:NVDA', new AbortController().signal), {
        dates: { earnings: [], dividends: [], splits: [] },
        isComplete: true,
      });
    },
  );
});

test('a non-2xx answer rejects, so the chart treats the symbol as having no events', async () => {
  for (const status of [400, 404, 429, 502]) {
    await withFetch(
      () => Response.json({ error: 'unavailable' }, { status }),
      async () => {
        await assert.rejects(fetchVwapEventDates('STOCK:NVDA', new AbortController().signal));
      },
    );
  }
});

test('a partial answer is published, kept out of the complete cache and asked again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  await withFetch(
    (_, callIndex) => Response.json(callIndex < 2 ? NVDA_WITHOUT_EARNINGS : NVDA_EVENTS),
    async (requested) => {
      const cache = createCache();
      const publish = mock.fn();
      const cancel = syncVwapEventDates(cache, ['STOCK:NVDA'], publish);
      await settle();
      assert.equal(requested.length, 1);
      assert.equal(publish.mock.callCount(), 1);
      // The VWAP uses the dividends it has; earnings stay unconfirmed.
      const partial = cache.latest['STOCK:NVDA'];
      assert.deepEqual(partial, { earnings: [], dividends: ['2025-09-11'], splits: [] });
      assert.equal(cache.complete['STOCK:NVDA'], undefined);

      t.mock.timers.tick(VWAP_EVENT_DATES_RETRY_DELAYS_MS[0] - 1);
      await settle();
      assert.equal(requested.length, 1, 'no retry before the delay');
      t.mock.timers.tick(1);
      await settle();
      assert.equal(requested.length, 2);
      assert.equal(cache.latest['STOCK:NVDA'], partial, 'the same partial dates keep their object');

      t.mock.timers.tick(VWAP_EVENT_DATES_RETRY_DELAYS_MS[1]);
      await settle();
      assert.equal(requested.length, 3);
      assert.deepEqual(cache.latest['STOCK:NVDA'].earnings, ['2025-08-27', '2025-11-19']);
      assert.equal(cache.complete['STOCK:NVDA'], cache.latest['STOCK:NVDA']);
      assert.equal(publish.mock.callCount(), 3);

      // Complete: no further retry within the hour, and a new request set does not fetch it again.
      t.mock.timers.tick(VWAP_EVENT_DATES_REFRESH_MS - 1);
      await settle();
      assert.equal(requested.length, 3);
      cancel();
      syncVwapEventDates(cache, ['STOCK:NVDA'], publish)();
      await settle();
      assert.equal(requested.length, 3);
    },
  );
});

test('failed requests are retried on a bounded schedule, and cancel stops the retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  await withFetch(
    () => Response.json({ error: 'unavailable' }, { status: 502 }),
    async (requested) => {
      const cache = createCache();
      syncVwapEventDates(cache, ['STOCK:NVDA'], () => {});
      await settle();
      for (const delay of VWAP_EVENT_DATES_RETRY_DELAYS_MS) {
        t.mock.timers.tick(delay);
        await settle();
      }
      assert.equal(requested.length, 1 + VWAP_EVENT_DATES_RETRY_DELAYS_MS.length);
      assert.deepEqual(cache.latest, {}, 'no dates: the VWAP accumulates without resets');
      t.mock.timers.tick(24 * 60 * 60 * 1000);
      await settle();
      assert.equal(requested.length, 1 + VWAP_EVENT_DATES_RETRY_DELAYS_MS.length, 'bounded');

      const cancel = syncVwapEventDates(cache, ['STOCK:NVDA'], () => {});
      await settle();
      const beforeCancel = requested.length;
      cancel();
      t.mock.timers.tick(VWAP_EVENT_DATES_RETRY_DELAYS_MS[0]);
      await settle();
      assert.equal(requested.length, beforeCancel, 'a cancelled sync schedules nothing');
    },
  );
});

test('a complete answer is asked again every hour while it is requested', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let answer: Record<string, unknown> = NVDA_EVENTS;
  await withFetch(
    () => Response.json(answer),
    async (requested) => {
      const cache = createCache();
      const publish = mock.fn();
      const cancel = syncVwapEventDates(cache, ['STOCK:NVDA'], publish);
      await settle();
      const loaded = cache.latest['STOCK:NVDA'];
      assert.equal(requested.length, 1);
      assert.equal(cache.complete['STOCK:NVDA'], loaded);

      t.mock.timers.tick(VWAP_EVENT_DATES_REFRESH_MS - 1);
      await settle();
      assert.equal(requested.length, 1, 'not before the hour');
      t.mock.timers.tick(1);
      await settle();
      assert.equal(requested.length, 2);
      assert.equal(cache.latest['STOCK:NVDA'], loaded, 'unchanged dates keep their object');
      assert.equal(cache.complete['STOCK:NVDA'], loaded);

      // An 8-K filed after the chart opened reaches it on the next refresh.
      answer = { ...NVDA_EVENTS, earnings: [...NVDA_EVENTS.earnings, '2026-02-25'] };
      t.mock.timers.tick(VWAP_EVENT_DATES_REFRESH_MS);
      await settle();
      assert.equal(requested.length, 3);
      const refreshed = cache.latest['STOCK:NVDA'];
      assert.notEqual(refreshed, loaded);
      assert.deepEqual(refreshed.earnings, ['2025-08-27', '2025-11-19', '2026-02-25']);
      assert.equal(cache.complete['STOCK:NVDA'], refreshed);

      // A refresh that comes back partial keeps the complete dates it would replace.
      answer = NVDA_WITHOUT_EARNINGS;
      t.mock.timers.tick(VWAP_EVENT_DATES_REFRESH_MS);
      await settle();
      assert.equal(requested.length, 4);
      assert.equal(cache.latest['STOCK:NVDA'], refreshed);
      assert.equal(publish.mock.callCount(), 4);

      cancel();
      t.mock.timers.tick(VWAP_EVENT_DATES_REFRESH_MS * 3);
      await settle();
      assert.equal(requested.length, 4, 'a cancelled sync refreshes nothing');
    },
  );
});

test('a change of the requested set keeps each answer on its own hour', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  await withFetch(
    (url) =>
      Response.json({
        ...NVDA_EVENTS,
        symbol: new URL(url, 'http://x').searchParams.get('symbol'),
      }),
    async (requested) => {
      const cache = createCache();
      const cancelFirst = syncVwapEventDates(cache, ['STOCK:NVDA'], () => {});
      await settle();
      cancelFirst();

      t.mock.timers.tick(VWAP_EVENT_DATES_REFRESH_MS - 1);
      const cancelSecond = syncVwapEventDates(cache, ['STOCK:NVDA', 'STOCK:AAPL'], () => {});
      await settle();
      assert.deepEqual(requested, [
        '/api/stocks/events?symbol=STOCK%3ANVDA',
        '/api/stocks/events?symbol=STOCK%3AAAPL',
      ]);

      // NVDA's answer turns an hour old now, not an hour after the set changed.
      t.mock.timers.tick(1);
      await settle();
      assert.deepEqual(requested.slice(2), ['/api/stocks/events?symbol=STOCK%3ANVDA']);

      cancelSecond();
      // Unmounted for over an hour: the next request set asks again at once.
      t.mock.timers.tick(VWAP_EVENT_DATES_REFRESH_MS * 2);
      const cancelThird = syncVwapEventDates(cache, ['STOCK:AAPL'], () => {});
      await settle();
      assert.deepEqual(requested.slice(3), ['/api/stocks/events?symbol=STOCK%3AAAPL']);
      cancelThird();
    },
  );
});

test('a refresh cancelled by a change of the requested set is asked again at once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let isUpstreamSlow = false;
  await withFetch(
    (_, __, signal) =>
      isUpstreamSlow
        ? new Promise<Response>((_resolve, reject) =>
            signal?.addEventListener('abort', () => reject(signal.reason)),
          )
        : Response.json(NVDA_EVENTS),
    async (requested) => {
      const cache = createCache();
      const cancelFirst = syncVwapEventDates(cache, ['STOCK:NVDA'], () => {});
      await settle();
      isUpstreamSlow = true;
      t.mock.timers.tick(VWAP_EVENT_DATES_REFRESH_MS);
      await settle();
      assert.equal(requested.length, 2, 'the refresh is in flight');
      cancelFirst();
      await settle();

      isUpstreamSlow = false;
      const cancelSecond = syncVwapEventDates(cache, ['STOCK:NVDA'], () => {});
      await settle();
      assert.equal(requested.length, 3, 'the unanswered refresh is not counted as fresh');
      cancelSecond();
    },
  );
});
