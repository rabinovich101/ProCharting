import assert from 'node:assert/strict';
import test from 'node:test';
import type { FinancialsDocumentState } from '../../procharts/features/financials/types.ts';
import { loadReadyFixture } from '../../procharts/tests/fixtures/financials/financials-fixtures.mts';
import type {
  FinancialsHttpAnswer,
  FinancialsRequest,
} from '../features/financials/api/financials-api.ts';
import {
  startFinancialsPoller,
  type FinancialsPollerOptions,
} from '../features/financials/lib/financials-poller.ts';

type Timer = { at: number; callback: () => void };

/** A clock the test moves by hand; `setTimer` handles are plain numbers. */
function createClock() {
  let nowMs = 0;
  let nextId = 1;
  const timers = new Map<number, Timer>();
  return {
    now: () => nowMs,
    setTimer: ((callback: () => void, delayMs: number) => {
      const id = nextId;
      nextId += 1;
      timers.set(id, { at: nowMs + delayMs, callback });
      return id;
    }) as unknown as FinancialsPollerOptions['setTimer'],
    clearTimer: ((id: number) => {
      timers.delete(id);
    }) as unknown as FinancialsPollerOptions['clearTimer'],
    /** Delays of the timers still armed, shortest first. */
    pendingDelays: () => [...timers.values()].map(({ at }) => at - nowMs).sort((a, b) => a - b),
    advance: (ms: number) => {
      nowMs += ms;
    },
    /** Moves to the next timer due within `limitMs` and runs it; `null` when none is. */
    runNext: (limitMs = Number.POSITIVE_INFINITY) => {
      const [entry] = [...timers.entries()].sort(([, left], [, right]) => left.at - right.at);
      if (!entry || entry[1].at - nowMs > limitMs) return null;
      const [id, timer] = entry;
      const waited = timer.at - nowMs;
      timers.delete(id);
      nowMs = timer.at;
      timer.callback();
      return waited;
    },
  };
}

const flush = async () => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

const answer = (overrides: Partial<FinancialsHttpAnswer>): FinancialsHttpAnswer => ({
  status: 200,
  body: undefined,
  retryAfter: null,
  stale: false,
  etag: null,
  ...overrides,
});

const pending = (retryAfter: string | null = null, retryAfterMs?: number) =>
  answer({ status: 202, body: { status: 'pending', retryAfterMs }, retryAfter });

/** AAPL with TradingView still pending: a ready answer that keeps polling. */
const readyPolling = () => {
  const response = loadReadyFixture('aapl');
  response.sections.tradingview = 'pending';
  return response;
};

function startPoller(
  answers: (FinancialsHttpAnswer | Promise<FinancialsHttpAnswer>)[],
  options: Partial<FinancialsPollerOptions> = {},
) {
  const clock = createClock();
  const states: FinancialsDocumentState[] = [];
  const requests: { request: FinancialsRequest; signal: AbortSignal }[] = [];
  const tokenReads: boolean[] = [];
  const poller = startFinancialsPoller({
    chartKey: 'STOCK:AAPL',
    readAccessToken: async ({ forceRefresh = false } = {}) => {
      tokenReads.push(forceRefresh);
      return forceRefresh ? 'refreshed' : 'cached';
    },
    requestAnswer: (request, signal) => {
      requests.push({ request, signal });
      const next = answers.shift();
      return next ? Promise.resolve(next) : Promise.reject(new Error('No answer left'));
    },
    onState: (state) => states.push(state),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    ...options,
  });
  return { clock, states, requests, tokenReads, poller, last: () => states.at(-1) };
}

test('polls a preparing symbol on the 2, 2, 3, 5, 8, then 15 s schedule', async () => {
  const run = startPoller(Array.from({ length: 8 }, () => pending()));
  await flush();
  assert.deepEqual(run.last(), { status: 'preparing', stillPreparing: false });
  const waits: (number | null)[] = [];
  for (let poll = 0; poll < 7; poll += 1) {
    waits.push(run.clock.runNext(15_000));
    await flush();
  }
  assert.deepEqual(waits, [2_000, 2_000, 3_000, 5_000, 8_000, 15_000, 15_000]);
  assert.equal(run.requests[0]?.request.chartKey, 'STOCK:AAPL');
  assert.equal(run.requests[0]?.request.accessToken, 'cached');
  run.poller.dispose();
});

test('waits the longest of the backoff, Retry-After and the body retryAfterMs', async () => {
  const run = startPoller([
    pending('10', 4_200),
    pending('1', 6_500),
    answer({ status: 429, retryAfter: '60' }),
  ]);
  await flush();
  // The poll, then the 60 s still-preparing clock.
  assert.deepEqual(run.clock.pendingDelays(), [10_000, 60_000]);
  run.clock.runNext(10_000);
  await flush();
  assert.deepEqual(run.clock.pendingDelays(), [6_500, 50_000]);
  run.clock.runNext(6_500);
  await flush();
  // A 429 keeps the preparing state and waits as long as the server asks.
  assert.deepEqual(run.last(), { status: 'preparing', stillPreparing: false });
  assert.deepEqual(run.clock.pendingDelays(), [43_500, 60_000]);
  run.poller.dispose();
});

test('the 60 s clock turns Preparing into Still preparing', async () => {
  const run = startPoller([pending('120')]);
  await flush();
  assert.equal(run.clock.runNext(), 60_000);
  assert.deepEqual(run.last(), { status: 'preparing', stillPreparing: true });
  run.poller.dispose();
});

test('a held body is revalidated with its ETag and a 304 keeps it on screen', async () => {
  const response = readyPolling();
  const run = startPoller([
    answer({ body: response, etag: '"tag-1"' }),
    answer({ status: 304, etag: '"tag-1"', stale: true }),
    answer({ status: 304, etag: '"tag-1"' }),
  ]);
  await flush();
  assert.equal(run.requests[0]?.request.etag, null);
  assert.equal(run.last()?.status, 'ready');
  run.clock.runNext(2_000);
  await flush();
  assert.equal(run.requests[1]?.request.etag, '"tag-1"');
  const revalidated = run.last();
  assert.equal(revalidated?.status, 'ready');
  if (revalidated?.status === 'ready') {
    assert.deepEqual(revalidated.response, response);
    // The stale flag comes from the 304's own headers.
    assert.equal(revalidated.isStale, true);
    assert.equal(revalidated.isPolling, false);
  }
  // Only the still-preparing clock: a stale copy is not polled.
  assert.deepEqual(run.clock.pendingDelays(), [58_000]);
  run.poller.dispose();
});

test('a 401 refreshes the session once, then reports signed out', async () => {
  const run = startPoller([answer({ status: 401 }), answer({ status: 401 })]);
  await flush();
  assert.deepEqual(run.tokenReads, [false, true]);
  assert.deepEqual(
    run.requests.map(({ request }) => request.accessToken),
    ['cached', 'refreshed'],
  );
  assert.deepEqual(run.last(), { status: 'signed-out' });
  run.poller.dispose();
});

test('the refreshed token is used, and a later 401 refreshes again', async () => {
  const run = startPoller([
    answer({ status: 401 }),
    answer({ body: readyPolling() }),
    answer({ status: 401 }),
    answer({ body: loadReadyFixture('aapl') }),
  ]);
  await flush();
  assert.equal(run.last()?.status, 'ready');
  run.clock.runNext(2_000);
  await flush();
  assert.deepEqual(run.tokenReads, [false, true, false, true]);
  const last = run.last();
  assert.equal(last?.status === 'ready' && last.isPolling, false);
  run.poller.dispose();
});

test('no session settles signed out without asking the route', async () => {
  const run = startPoller([], { readAccessToken: async () => null });
  await flush();
  assert.deepEqual(run.last(), { status: 'signed-out' });
  assert.equal(run.requests.length, 0);
  run.poller.dispose();
});

test('an unreachable account server fails with Retry instead of signing out', async () => {
  const run = startPoller([answer({ status: 401 })], {
    readAccessToken: async ({ forceRefresh = false } = {}) => {
      if (forceRefresh) throw new Error('The account server could not be reached.');
      return 'cached';
    },
  });
  await flush();
  assert.deepEqual(run.last(), { status: 'failed' });
  run.poller.dispose();
});

test('502 and 503 fail before a document and keep one after it', async () => {
  const before = startPoller([answer({ status: 503, retryAfter: '30' })]);
  await flush();
  assert.deepEqual(before.last(), { status: 'failed' });
  // Only the still-preparing clock: a failure is never retried on its own.
  assert.deepEqual(before.clock.pendingDelays(), [60_000]);
  before.poller.dispose();

  const after = startPoller([answer({ body: readyPolling() }), answer({ status: 502 })]);
  await flush();
  after.clock.runNext(2_000);
  await flush();
  const kept = after.last();
  assert.equal(kept?.status, 'ready');
  assert.equal(kept?.status === 'ready' && kept.isPolling, false);
  after.poller.dispose();
});

test('an unavailable answer settles with its reason', async () => {
  const run = startPoller([
    answer({ body: { status: 'unavailable', symbol: 'AAPL', reason: 'unsupported-instrument' } }),
  ]);
  await flush();
  assert.deepEqual(run.last(), { status: 'unavailable', reason: 'unsupported-instrument' });
  assert.deepEqual(run.clock.pendingDelays(), [60_000]);
  run.poller.dispose();
});

test('pause aborts the request in flight without failing; resume asks again', async () => {
  let release: (value: FinancialsHttpAnswer) => void = () => undefined;
  const run = startPoller([
    new Promise<FinancialsHttpAnswer>((resolve) => {
      release = resolve;
    }),
    pending(),
  ]);
  await flush();
  assert.equal(run.requests.length, 1);
  run.poller.pause();
  assert.equal(run.requests[0]?.signal.aborted, true);
  release(answer({ body: loadReadyFixture('aapl') }));
  await flush();
  assert.deepEqual(run.states, []);
  run.poller.resume();
  await flush();
  assert.equal(run.requests.length, 2);
  assert.deepEqual(run.last(), { status: 'preparing', stillPreparing: false });
  run.poller.dispose();
});

test('pause holds the next poll and resume keeps its due time', async () => {
  const run = startPoller([pending(), pending(), pending()]);
  await flush();
  run.clock.advance(500);
  run.poller.pause();
  assert.deepEqual(run.clock.pendingDelays(), []);
  run.clock.advance(1_000);
  run.poller.resume();
  assert.equal(run.clock.pendingDelays()[0], 500);
  run.clock.runNext(500);
  await flush();
  // Past the due time while paused: the poll runs on resume, the attempt count carried over.
  run.poller.pause();
  run.clock.advance(10_000);
  run.poller.resume();
  assert.equal(run.clock.runNext(0), 0);
  await flush();
  assert.equal(run.requests.length, 3);
  assert.equal(run.clock.pendingDelays()[0], 3_000);
  run.poller.dispose();
});

test('a chain started in the background asks nothing until resumed', async () => {
  const run = startPoller([pending()], { paused: true });
  await flush();
  assert.equal(run.requests.length, 0);
  assert.deepEqual(run.clock.pendingDelays(), []);
  run.poller.resume();
  await flush();
  assert.equal(run.requests.length, 1);
  run.poller.dispose();
});

test('dispose stops the chain', async () => {
  const run = startPoller([pending(), pending()]);
  await flush();
  run.poller.dispose();
  assert.deepEqual(run.clock.pendingDelays(), []);
  run.poller.resume();
  await flush();
  assert.equal(run.requests.length, 1);
});
