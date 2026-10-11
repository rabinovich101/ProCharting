import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { toYahooSymbols } from '../../../packages/scanner-core/src/financials/identity.ts';
import { YahooUnavailableError } from '../src/financials-sources.ts';
import {
  buildYahooDividendsUrl,
  YAHOO_TIMEOUT_MS,
  YahooDividendsClient,
  YahooRequestError,
} from '../src/yahoo-dividends.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

const aaplFixture = JSON.parse(
  readFileSync(new URL('./fixtures/financials/yahoo-dividends-aapl.json', import.meta.url), 'utf8'),
) as { capturedAt: string; request: string; body: unknown };

/** A clock that moves only when the client sleeps or the test moves it. */
const createFakeClock = (startMs = Date.parse('2026-10-11T12:00:00Z')) => {
  let nowMs = startMs;
  const sleeps: number[] = [];
  return {
    now: () => nowMs,
    advance: (ms: number) => {
      nowMs += ms;
    },
    sleeps,
    sleep: async (ms: number, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      sleeps.push(ms);
      nowMs += ms;
    },
  };
};

interface RecordedRequest {
  url: string;
  at: number;
  userAgent: string | null;
  signal: AbortSignal | null;
}

const NOT_FOUND_BODY = {
  chart: { result: null, error: { code: 'Not Found', description: 'No data found' } },
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const createClient = (
  respond: (url: string, call: number, signal: AbortSignal | null) => Response | Promise<Response>,
  overrides: { enabled?: boolean; timeoutMs?: number; startMs?: number } = {},
) => {
  const clock = createFakeClock(overrides.startMs);
  const requests: RecordedRequest[] = [];
  const warnings: string[] = [];
  const stubFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const signal = init?.signal ?? null;
    requests.push({
      url: String(input),
      at: clock.now(),
      userAgent: headers.get('user-agent'),
      signal,
    });
    return respond(String(input), requests.length, signal);
  }) as typeof fetch;
  const client = new YahooDividendsClient({
    enabled: overrides.enabled ?? true,
    fetch: stubFetch,
    now: clock.now,
    sleep: clock.sleep,
    warn: (message) => warnings.push(message),
    timeoutMs: overrides.timeoutMs,
  });
  return { client, clock, requests, warnings };
};

const neverAborted = new AbortController().signal;

const assertUnavailable = (reason: string, retryAt?: number) => (error: unknown) => {
  assert.ok(error instanceof YahooUnavailableError, String(error));
  assert.equal(error.reason, reason);
  if (retryAt !== undefined) assert.equal(error.retryAt, retryAt);
  return true;
};

test('Yahoo spellings: the symbol as given, then the dash form of a dot class share or unit', () => {
  assert.deepEqual(toYahooSymbols('AAPL'), ['AAPL', null]);
  assert.deepEqual(toYahooSymbols('BRK.B'), ['BRK.B', 'BRK-B']);
  assert.deepEqual(toYahooSymbols('BF.B'), ['BF.B', 'BF-B']);
  assert.deepEqual(toYahooSymbols('AAC.U'), ['AAC.U', 'AAC-UN']);
  assert.deepEqual(toYahooSymbols('ABC.WS'), ['ABC.WS', null]);
});

test('the request is the captured one: 1 January eight UTC years back to now, daily, dividends', async () => {
  const capturedAtMs = Date.parse(aaplFixture.capturedAt);
  const { client, requests } = createClient(() => json(aaplFixture.body), {
    startMs: capturedAtMs,
  });
  const answer = await client.fetchDividends('AAPL', neverAborted);
  assert.deepEqual(answer, { yahooSymbol: 'AAPL', body: aaplFixture.body });
  assert.equal(requests.length, 1);
  assert.equal(`GET ${requests[0].url} User-Agent: ${requests[0].userAgent}`, aaplFixture.request);
  const url = new URL(requests[0].url);
  assert.equal(url.searchParams.get('period1'), String(Date.UTC(2018, 0, 1) / 1000));
  assert.equal(url.searchParams.get('period2'), String(Math.ceil(capturedAtMs / 1000)));
  assert.equal(url.searchParams.get('interval'), '1d');
  assert.equal(url.searchParams.get('events'), 'div,splits');
  assert.equal(url.searchParams.get('includeAdjustedClose'), 'false');
  // The window starts on 1 January of the UTC year, whatever the day.
  assert.equal(
    new URL(buildYahooDividendsUrl('KO', Date.parse('2027-01-01T00:00:00Z'))).searchParams.get(
      'period1',
    ),
    String(Date.UTC(2019, 0, 1) / 1000),
  );
  assert.equal(client.requestsSent, 1);
  const snapshot = client.snapshot(capturedAtMs);
  assert.equal(snapshot.state, 'enabled');
  assert.equal(snapshot.lastSuccessAt, capturedAtMs);
  assert.equal(snapshot.source, 'yahoo-dividends');
  assert.equal(snapshot.contentRevision, 1);
});

test('a 404 or a Not Found chart tries the alternative spelling once; two misses are null', async () => {
  const brk = createClient((url) =>
    url.includes('/BRK.B?') ? json(NOT_FOUND_BODY, 404) : json(aaplFixture.body),
  );
  const answer = await brk.client.fetchDividends('BRK.B', neverAborted);
  assert.equal(answer?.yahooSymbol, 'BRK-B');
  assert.deepEqual(
    brk.requests.map((request) => new URL(request.url).pathname),
    ['/v8/finance/chart/BRK.B', '/v8/finance/chart/BRK-B'],
  );
  assert.equal(brk.client.requestsSent, 2, 'both spellings count');
  assert.equal(brk.requests[1].at - brk.requests[0].at, 2_000, 'the second waits for its slot');

  // Yahoo also answers an unknown symbol with a 200 carrying the error.
  const notFoundBody = createClient((url) =>
    url.includes('/BF.B?') ? json(NOT_FOUND_BODY) : json(aaplFixture.body),
  );
  assert.equal(
    (await notFoundBody.client.fetchDividends('BF.B', neverAborted))?.yahooSymbol,
    'BF-B',
  );

  const neither = createClient(() => json(NOT_FOUND_BODY, 404));
  assert.equal(await neither.client.fetchDividends('BRK.B', neverAborted), null);
  assert.equal(neither.requests.length, 2);
  const single = createClient(() => json(NOT_FOUND_BODY, 404));
  assert.equal(await single.client.fetchDividends('ZZZZQX', neverAborted), null);
  assert.equal(single.requests.length, 1, 'no alternative for a plain symbol');
  assert.equal(single.client.isAvailable(single.clock.now()), true, 'a miss is not a failure');
});

test('a 429 pauses every request for Retry-After, refusing them without a request', async () => {
  const { client, clock, requests, warnings } = createClient(() =>
    json({}, 429, { 'retry-after': '120' }),
  );
  const startMs = clock.now();
  await assert.rejects(
    client.fetchDividends('KO', neverAborted),
    assertUnavailable('rate-limited', startMs + 120_000),
  );
  await assert.rejects(client.fetchDividends('O', neverAborted), assertUnavailable('rate-limited'));
  assert.equal(requests.length, 1, 'refused while paused, not sent');
  assert.equal(warnings.length, 1, 'one warning per opening');
  assert.match(warnings[0], /\[scanner\] Yahoo rate-limited; no request for 120 s/);
  assert.deepEqual(
    (({ state, reason, pausedUntil, failures }) => ({ state, reason, pausedUntil, failures }))(
      client.snapshot(clock.now()),
    ),
    { state: 'paused', reason: 'rate-limited', pausedUntil: startMs + 120_000, failures: 1 },
  );
  clock.advance(120_000);
  assert.equal(client.isAvailable(clock.now()), true);
});

test('403, 429 and 503 without Retry-After pause 30 minutes, doubling, capped at 6 hours', async () => {
  const statuses = [429, 503, 403, 429, 429, 429];
  const { client, clock } = createClient((_url, call) =>
    call === statuses.length
      ? json({}, 403, { 'retry-after': '86400' })
      : json({}, statuses[call - 1]),
  );
  const pauses: number[] = [];
  for (let attempt = 0; attempt < statuses.length; attempt += 1) {
    const startMs = clock.now();
    await assert.rejects(client.fetchDividends('KO', neverAborted), (error: unknown) => {
      assert.ok(error instanceof YahooUnavailableError);
      pauses.push((error.retryAt - startMs) / MINUTE_MS);
      clock.advance(error.retryAt - startMs);
      return true;
    });
  }
  assert.deepEqual(pauses, [30, 60, 120, 240, 360, 360]);
});

test('a 5xx is charged to the request that opened the circuit, and to no request after it', async () => {
  let status = 500;
  const { client, clock, requests } = createClient(() => json({}, status));
  await assert.rejects(client.fetchDividends('KO', neverAborted), (error: unknown) => {
    assert.ok(error instanceof YahooRequestError, 'the symbol fails: it is charged');
    assert.equal(error.status, 500);
    return true;
  });
  const openedAt = clock.now();
  await assert.rejects(
    client.fetchDividends('O', neverAborted),
    assertUnavailable('server-error', openedAt + 5 * MINUTE_MS),
  );
  assert.equal(requests.length, 1);
  const pauses: number[] = [5];
  for (const next of [502, 504, 500, 500]) {
    clock.advance(pauses.at(-1)! * MINUTE_MS);
    status = next;
    const startMs = clock.now();
    await assert.rejects(client.fetchDividends('KO', neverAborted), YahooRequestError);
    pauses.push((client.snapshot(clock.now()).pausedUntil! - startMs) / MINUTE_MS);
  }
  assert.deepEqual(pauses, [5, 10, 20, 40, 60], 'doubling, capped at 1 hour');
  // A success closes the escalation.
  clock.advance(HOUR_MS);
  status = 200;
  await client.fetchDividends('KO', neverAborted);
  assert.equal(client.snapshot(clock.now()).failures, 0);
});

test('requests start at least 2 s apart', async () => {
  const { client, clock, requests } = createClient(() => json(aaplFixture.body));
  await client.fetchDividends('AAPL', neverAborted);
  await client.fetchDividends('KO', neverAborted);
  clock.advance(500);
  await client.fetchDividends('O', neverAborted);
  assert.deepEqual(clock.sleeps, [2_000, 1_500]);
  assert.deepEqual(
    requests.map((request) => request.at - requests[0].at),
    [0, 2_000, 4_000],
  );
});

test('60 requests in a rolling hour pause the client for the budget, without escalation', async () => {
  const { client, clock, requests, warnings } = createClient(() => json(NOT_FOUND_BODY, 404));
  const firstAt = clock.now();
  for (let request = 0; request < 60; request += 1) {
    await client.fetchDividends('ZZZZQX', neverAborted);
  }
  assert.equal(requests.length, 60);
  assert.equal(client.isAvailable(clock.now()), false);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Yahoo budget/);
  await assert.rejects(
    client.fetchDividends('KO', neverAborted),
    assertUnavailable('budget', firstAt + HOUR_MS),
  );
  assert.equal(requests.length, 60, 'never waited on, never sent');
  const snapshot = client.snapshot(clock.now());
  assert.deepEqual(
    [snapshot.state, snapshot.reason, snapshot.pausedUntil, snapshot.failures],
    ['paused', 'budget', firstAt + HOUR_MS, 0],
  );
  clock.advance(firstAt + HOUR_MS - clock.now());
  assert.equal(client.isAvailable(clock.now()), true, 'the oldest request left the hour');
});

test('the 12 s timeout aborts the request, charges it and opens a 5-minute circuit', async () => {
  assert.equal(YAHOO_TIMEOUT_MS, 12_000);
  const { client, clock, requests } = createClient(
    (_url, _call, signal) =>
      new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
    { timeoutMs: 20 },
  );
  await assert.rejects(client.fetchDividends('KO', neverAborted), (error: unknown) => {
    assert.ok(error instanceof YahooRequestError);
    assert.match(error.message, /timed out after 20 ms/);
    return true;
  });
  assert.equal(requests[0].signal?.aborted, true);
  const snapshot = client.snapshot(clock.now());
  assert.deepEqual(
    [snapshot.state, snapshot.reason, snapshot.pausedUntil! - clock.now()],
    ['paused', 'server-error', 5 * MINUTE_MS],
  );
  assert.match(snapshot.lastError!, /did not answer within 20 ms/);
});

test('a network error is a server error; an unreadable body or a 400 is the symbol alone', async () => {
  const network = createClient(() => Promise.reject(new TypeError('fetch failed')));
  await assert.rejects(
    network.client.fetchDividends('KO', neverAborted),
    /request failed: fetch failed/,
  );
  assert.equal(network.client.snapshot(network.clock.now()).reason, 'server-error');

  const garbled = createClient(() => new Response('<html>', { status: 200 }));
  await assert.rejects(garbled.client.fetchDividends('KO', neverAborted), /not JSON/);
  assert.equal(garbled.client.isAvailable(garbled.clock.now()), true);

  const badRequest = createClient(() => json({ chart: { error: { code: 'Bad Request' } } }, 400));
  await assert.rejects(badRequest.client.fetchDividends('KO', neverAborted), (error: unknown) => {
    assert.ok(error instanceof YahooRequestError);
    assert.equal(error.status, 400);
    return true;
  });
  assert.equal(badRequest.client.isAvailable(badRequest.clock.now()), true);
});

test('an abort rethrows its reason and opens nothing', async () => {
  const { client, clock, requests } = createClient(
    (_url, _call, signal) =>
      new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('aborted fetch')), { once: true });
      }),
  );
  const controller = new AbortController();
  const pending = client.fetchDividends('KO', controller.signal);
  const reason = new Error('worker stopping');
  setImmediate(() => controller.abort(reason));
  await assert.rejects(pending, (error: unknown) => error === reason);
  assert.equal(requests.length, 1);
  assert.equal(client.isAvailable(clock.now()), true);
  assert.equal(client.snapshot(clock.now()).lastFailureAt, null);

  // Already aborted: nothing is sent.
  const waiting = new AbortController();
  waiting.abort(reason);
  await assert.rejects(
    client.fetchDividends('O', waiting.signal),
    (error: unknown) => error === reason,
  );
  assert.equal(requests.length, 1);
});

test('a disabled client never sends and reads disabled', async () => {
  const { client, clock, requests } = createClient(() => json(aaplFixture.body), {
    enabled: false,
  });
  assert.equal(client.enabled, false);
  assert.equal(client.isAvailable(clock.now()), false);
  assert.equal(client.snapshot(clock.now()).state, 'disabled');
  assert.equal(client.snapshot(clock.now()).pausedUntil, null);
  await assert.rejects(client.fetchDividends('AAPL', neverAborted), /disabled/);
  assert.equal(requests.length, 0);
});

test('restore() takes over a running pause, keeps the last success, and refills the hour', () => {
  const { client, clock } = createClient(() => json(aaplFixture.body));
  const nowMs = clock.now();
  client.restore(
    {
      source: 'yahoo-dividends',
      state: 'paused',
      reason: 'rate-limited',
      pausedUntil: nowMs + 20 * MINUTE_MS,
      failures: 2,
      lastSuccessAt: nowMs - HOUR_MS,
      lastFailureAt: nowMs - 40 * MINUTE_MS,
      lastError: 'Yahoo answered HTTP 429',
      contentRevision: 1,
    },
    [],
    nowMs,
  );
  assert.deepEqual(client.snapshot(nowMs), {
    source: 'yahoo-dividends',
    state: 'paused',
    reason: 'rate-limited',
    pausedUntil: nowMs + 20 * MINUTE_MS,
    failures: 2,
    lastSuccessAt: nowMs - HOUR_MS,
    lastFailureAt: nowMs - 40 * MINUTE_MS,
    lastError: 'Yahoo answered HTTP 429',
    contentRevision: 1,
  });

  // An expired pause is not taken over; the facts still are. Runs refill the budget.
  const seeded = createClient(() => json(aaplFixture.body));
  const runAt = nowMs - 30 * MINUTE_MS;
  seeded.client.restore(
    {
      source: 'yahoo-dividends',
      state: 'paused',
      reason: 'server-error',
      pausedUntil: nowMs - MINUTE_MS,
      failures: 3,
      lastSuccessAt: nowMs - 2 * HOUR_MS,
      lastFailureAt: nowMs - 6 * MINUTE_MS,
      lastError: 'Yahoo answered HTTP 502',
      contentRevision: 1,
    },
    [
      { startedAtMs: runAt, quoteSessions: 3, quoteSymbols: 20, yahooRequests: 60 },
      { startedAtMs: runAt + MINUTE_MS, quoteSessions: 1, quoteSymbols: 9, yahooRequests: 0 },
    ],
    nowMs,
  );
  const snapshot = seeded.client.snapshot(nowMs);
  assert.deepEqual(
    [
      snapshot.state,
      snapshot.reason,
      snapshot.pausedUntil,
      snapshot.failures,
      snapshot.lastSuccessAt,
    ],
    ['paused', 'budget', runAt + HOUR_MS, 0, nowMs - 2 * HOUR_MS],
  );
});
