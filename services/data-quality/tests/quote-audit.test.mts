import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { Db } from '../../market-data/src/db.ts';
import { auditStockQuotes } from '../src/quote-audit.ts';

const originalFetch = globalThis.fetch;
const originalKey = process.env.ALPACA_API_KEY;
const originalSecret = process.env.ALPACA_SECRET_KEY;
process.env.ALPACA_API_KEY = 'quote-test-key';
process.env.ALPACA_SECRET_KEY = 'quote-test-secret';
const time = (date: string) => Date.parse(date);
const close = 340.739990234375;
const price = 363.46;
const correctQuote = () => ({
  symbol: 'ALAB',
  lastPrice: price,
  previousClose: close,
  previousCloseTime: time('2026-09-21T13:30:00Z'),
  quoteTime: time('2026-09-22T20:00:01Z'),
  exchangeTimezoneName: 'America/New_York',
  instrumentType: 'EQUITY',
  priceChange: price - close,
  priceChangePercent: ((price - close) / close) * 100,
});
let quote: Record<string, unknown>;
let calendarDates: string[];
let referenceDates: string[];
let referenceCloses: (number | null)[];
let splits: Record<string, unknown>;
let referenceTimezone: string;
let referenceSymbol: string;
let snapshotFails: boolean;
let referenceFails: boolean;
let duplicateQuote: boolean;
let omitQuote: boolean;
/** Replaces the snapshot answer, e.g. the route's 404 for a symbol with no quote. */
let snapshotAnswer: (() => Response) | null;
const requests: string[] = [];
const saved: Array<{
  source: string;
  key: string;
  kind: string;
  details: Record<string, unknown>;
}> = [];
const resolved: string[] = [];
/** Not-quoted hold rows written: [lease name, duration ms]. */
const holds: Array<[string, number]> = [];
const db = {
  async query(sql: string, values: unknown[]) {
    if (sql.includes('insert into public.data_quality_leases')) {
      if (String(values[0]).startsWith('quote-hold:')) {
        holds.push([String(values[0]), Number(values[1])]);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [{ expires_at: new Date(Date.now() + 600_000).toISOString() }], rowCount: 1 };
    }
    if (sql.includes('update public.data_quality_leases')) return { rows: [], rowCount: 1 };
    if (sql.includes('insert into public.data_quality_issues')) {
      saved.push({
        key: String(values[0]),
        source: String(values[1]),
        kind: String(values[2]),
        details: JSON.parse(String(values[7])),
      });
    } else if (sql.includes('update public.data_quality_issues')) {
      resolved.push(...(values[0] as string[]));
    } else {
      throw new Error(`Unexpected query: ${sql}`);
    }
    return { rows: [{ accepted: true }], rowCount: 1 };
  },
} as unknown as Db;

beforeEach(() => {
  quote = correctQuote();
  calendarDates = ['2026-09-17', '2026-09-18', '2026-09-21', '2026-09-22'];
  referenceDates = ['2026-09-18T13:30:00Z', '2026-09-21T13:30:00Z', '2026-09-22T13:30:00Z'];
  referenceCloses = [303.25, close, null];
  splits = {};
  referenceTimezone = 'America/New_York';
  referenceSymbol = 'ALAB';
  snapshotFails = false;
  referenceFails = false;
  duplicateQuote = false;
  omitQuote = false;
  snapshotAnswer = null;
  saved.length = 0;
  holds.length = 0;
  resolved.length = 0;
  requests.length = 0;
});
globalThis.fetch = (async (input) => {
  const url = new URL(String(input));
  requests.push(url.toString());
  if (url.hostname === 'snapshots.test') {
    if (snapshotAnswer) return snapshotAnswer();
    if (snapshotFails) throw new Error('private-response-and-credential');
    return Response.json({ tickers: omitQuote ? [] : duplicateQuote ? [quote, quote] : [quote] });
  }
  if (url.hostname === 'api.alpaca.markets') {
    return Response.json(calendarDates.map((date) => ({ date, open: '09:30', close: '16:00' })));
  }
  if (url.hostname === 'query2.finance.yahoo.com') {
    if (referenceFails) throw new Error('private-provider-body');
    return Response.json({
      chart: {
        result: [
          {
            meta: {
              symbol: referenceSymbol,
              instrumentType: 'EQUITY',
              exchangeTimezoneName: referenceTimezone,
            },
            timestamp: referenceDates.map((date) => time(date) / 1000),
            indicators: {
              quote: [{ close: referenceCloses }],
              adjclose: [{ adjclose: [1, 2, 3] }],
            },
            events: { splits },
          },
        ],
      },
    });
  }
  throw new Error(`Unexpected host ${url.hostname}`);
}) as typeof fetch;
after(() => {
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
  else process.env.ALPACA_API_KEY = originalKey;
  if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
  else process.env.ALPACA_SECRET_KEY = originalSecret;
});
const audit = () =>
  auditStockQuotes(db, {
    snapshotUrl: 'https://snapshots.test/api/stocks/snapshots?extended=1',
    symbols: ['ALAB'],
    timeoutMs: 1000,
  });

test('ALAB null latest candle: accept +6.67% against the independently verified September 21 close', async () => {
  assert.deepEqual(await audit(), { checked: 1, healthy: 1, mismatched: 0, unavailable: 0 });
  assert.deepEqual(resolved, ['quote:stocks:ALAB']);
  assert.equal(saved.length, 0);
  assert.ok(requests.some((url) => url.includes('query2.finance.yahoo.com')));
  assert.equal(new URL(requests[0]!).searchParams.has('extended'), false);
});

test('empty preferred Alpaca credentials fall back to forwarded legacy aliases', async () => {
  const credentialNames = [
    'ALPACA_API_KEY',
    'ALPACA_SECRET_KEY',
    'ALPACA_API_KEY_ID',
    'ALPACA_API_SECRET_KEY',
  ];
  const previousCredentials = new Map(credentialNames.map((name) => [name, process.env[name]]));
  const fixtureFetch = globalThis.fetch;
  let calendarRequests = 0;
  process.env.ALPACA_API_KEY = '';
  process.env.ALPACA_SECRET_KEY = '';
  process.env.ALPACA_API_KEY_ID = 'legacy-test-key';
  process.env.ALPACA_API_SECRET_KEY = 'legacy-test-secret';
  quote.quoteTime = time('2026-09-24T20:00:01Z');
  quote.previousCloseTime = time('2026-09-23T13:30:00Z');
  calendarDates = ['2026-09-22', '2026-09-23', '2026-09-24'];
  referenceDates = ['2026-09-23T13:30:00Z', '2026-09-24T13:30:00Z'];
  referenceCloses = [close, null];
  globalThis.fetch = async (input, init) => {
    if (new URL(String(input)).hostname === 'api.alpaca.markets') {
      calendarRequests += 1;
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('APCA-API-KEY-ID'), 'legacy-test-key');
      assert.equal(headers.get('APCA-API-SECRET-KEY'), 'legacy-test-secret');
    }
    return fixtureFetch(input, init);
  };
  try {
    assert.deepEqual(await audit(), { checked: 1, healthy: 1, mismatched: 0, unavailable: 0 });
    assert.equal(calendarRequests, 1, 'the audit must verify a fresh calendar using the aliases');
    assert.deepEqual(resolved, ['quote:stocks:ALAB']);
    assert.equal(saved.length, 0);
  } finally {
    globalThis.fetch = fixtureFetch;
    for (const [name, value] of previousCredentials) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('ALAB internally consistent +19.85% using September 18 is a persisted mismatch', async () => {
  quote.previousClose = 303.25;
  quote.previousCloseTime = time('2026-09-18T13:30:00Z');
  quote.priceChange = price - 303.25;
  quote.priceChangePercent = ((price - 303.25) / 303.25) * 100;
  assert.deepEqual(await audit(), { checked: 1, healthy: 0, mismatched: 1, unavailable: 0 });
  assert.deepEqual(resolved, []);
  assert.equal(saved[0]?.key, 'quote:stocks:ALAB');
  assert.equal(saved[0]?.kind, 'quote_consistency');
  assert.equal(saved[0]?.details.expectedPreviousSession, '2026-09-21');
  assert.equal(Number(saved[0]?.details.expectedPercent).toFixed(2), '6.67');
  assert.deepEqual(saved[0]?.details.mismatches, [
    'baseline_session',
    'previous_close',
    'price_change',
    'percentage_change',
  ]);
});

test('changing only the displayed percentage is detected independently of baseline and dollar change', async () => {
  quote.priceChangePercent = 19.85;
  assert.equal((await audit()).mismatched, 1);
  assert.deepEqual(saved[0]?.details.mismatches, ['percentage_change']);
});

test('an older baseline date is rejected even when its price happens to match', async () => {
  quote.previousCloseTime = time('2026-09-18T13:30:00Z');
  assert.equal((await audit()).mismatched, 1);
  assert.deepEqual(saved[0]?.details.mismatches, ['baseline_session']);
});

test('a missing exact prior session cannot be replaced by an older available close', async () => {
  referenceDates.splice(1, 1);
  referenceCloses.splice(1, 1);
  assert.equal((await audit()).unavailable, 1);
  assert.equal(saved[0]?.details.reason, 'previous_session_close_unavailable');
  assert.deepEqual(resolved, []);
});

test('a null prior-session close is insufficient evidence and does not resolve a mismatch', async () => {
  referenceCloses[1] = null;
  assert.equal((await audit()).unavailable, 1);
  assert.deepEqual(resolved, []);
});

test('a complete current candle has the same result as a null current candle', async () => {
  referenceCloses[2] = price;
  assert.equal((await audit()).healthy, 1);
});

test('premarket or weekend reads anchor to Friday quoteTime, not the wall-clock day', async () => {
  quote.quoteTime = time('2026-09-18T20:00:01Z');
  quote.previousCloseTime = time('2026-09-17T13:30:00Z');
  calendarDates = ['2026-09-16', '2026-09-17', '2026-09-18'];
  referenceDates = ['2026-09-17T13:30:00Z', '2026-09-18T13:30:00Z'];
  referenceCloses = [close, null];
  assert.equal((await audit()).healthy, 1);
});

test('the calendar skips the Labor Day holiday rather than assuming the prior weekday traded', async () => {
  quote.quoteTime = time('2026-09-08T20:00:01Z');
  quote.previousCloseTime = time('2026-09-04T13:30:00Z');
  calendarDates = ['2026-09-03', '2026-09-04', '2026-09-08'];
  referenceDates = ['2026-09-04T13:30:00Z', '2026-09-08T13:30:00Z'];
  referenceCloses = [close, null];
  assert.equal((await audit()).healthy, 1);
});

test('a UTC-midnight quote uses its New York date, including extended exchange closing prints', async () => {
  quote.quoteTime = time('2026-09-23T00:00:01Z');
  assert.equal((await audit()).healthy, 1);
});

for (const field of ['quoteTime', 'previousCloseTime', 'exchangeTimezoneName']) {
  test(`missing ${field} is unavailable, never a healthy quote`, async () => {
    quote[field] = null;
    assert.equal((await audit()).unavailable, 1);
    assert.deepEqual(resolved, []);
  });
}

test('foreign exchanges and overnight futures require their own verified calendar', async () => {
  quote.exchangeTimezoneName = 'Asia/Tokyo';
  assert.equal((await audit()).unavailable, 1);
  assert.equal(saved[0]?.details.reason, 'unsupported_market_calendar');
  quote.exchangeTimezoneName = 'America/New_York';
  quote.instrumentType = 'FUTURE';
  assert.equal((await audit()).unavailable, 1);
  assert.equal(saved[1]?.details.reason, 'unsupported_market_calendar');
  assert.deepEqual(resolved, []);
});

test('unverified split adjustments cannot certify a different price basis', async () => {
  splits = { '1790107200': { numerator: 2, denominator: 1 } };
  assert.equal((await audit()).unavailable, 1);
  assert.equal(saved[0]?.details.reason, 'split_basis_unverified');
});

test('the reference must match the requested symbol and exchange', async () => {
  referenceSymbol = 'OTHER';
  assert.equal((await audit()).unavailable, 1);
  referenceSymbol = 'ALAB';
  referenceTimezone = 'Europe/London';
  assert.equal((await audit()).unavailable, 1);
  assert.deepEqual(resolved, []);
});

test('rounded display values pass but a visible percentage difference fails', async () => {
  quote.priceChange = 22.72;
  quote.priceChangePercent = 6.67;
  quote.previousClose = 340.74;
  assert.equal((await audit()).healthy, 1);
  quote.priceChangePercent = 6.68;
  assert.equal((await audit()).mismatched, 1);
});

test('provider failure stays unavailable and does not persist private error text', async () => {
  referenceFails = true;
  assert.equal((await audit()).unavailable, 1);
  assert.equal(saved[0]?.details.reason, 'reference_unavailable');
  assert.equal(JSON.stringify(saved).includes('private-provider'), false);
  assert.deepEqual(resolved, []);
});

test('snapshot failures, omissions, and duplicates do not become healthy coverage', async () => {
  snapshotFails = true;
  assert.equal((await audit()).unavailable, 1);
  assert.equal(saved[0]?.details.reason, 'snapshot_unavailable');
  snapshotFails = false;
  omitQuote = true;
  assert.equal((await audit()).unavailable, 1);
  omitQuote = false;
  duplicateQuote = true;
  assert.equal((await audit()).unavailable, 1);
  assert.equal(JSON.stringify(saved).includes('private-response'), false);
  assert.deepEqual(resolved, []);
});

test('shutdown does not record aborted requests as failures or recover incidents', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    auditStockQuotes(db, {
      snapshotUrl: 'https://snapshots.test',
      symbols: ['ALAB'],
      timeoutMs: 1000,
      signal: controller.signal,
    }),
  );
  assert.equal(saved.length, 0);
  assert.deepEqual(resolved, []);
  assert.equal(requests.length, 0);
});

const notQuotedAnswer = (unavailable: unknown, code = 'NOT_FOUND') => () =>
  Response.json(
    { error: { code, message: 'No quote is available for the requested symbols.' }, unavailable },
    { status: 404 },
  );

test('a symbol the snapshot route reports as unquotable is recorded and held for the cooldown', async () => {
  for (const reason of ['not_found', 'no_quote_baseline']) {
    saved.length = 0;
    holds.length = 0;
    requests.length = 0;
    snapshotAnswer = notQuotedAnswer([{ symbol: 'ALAB', reason }]);
    const summary = await auditStockQuotes(db, {
      snapshotUrl: 'https://snapshots.test/api/stocks/snapshots',
      symbols: ['ALAB'],
      timeoutMs: 1000,
      notQuotedCooldownMs: 86_400_000,
    });
    assert.deepEqual(summary, { checked: 1, healthy: 0, mismatched: 0, unavailable: 1 });
    assert.equal(saved[0]?.details.reason, 'snapshot_not_quoted');
    assert.deepEqual(holds, [['quote-hold:stocks:ALAB', 86_400_000]]);
    assert.deepEqual(
      requests.map((url) => new URL(url).hostname),
      ['snapshots.test'],
      'no reference provider is asked about a symbol without a quote',
    );
    assert.deepEqual(resolved, []);
  }
});

test('only the snapshot route\'s own no-quote answer starts a cooldown', async () => {
  for (const answer of [
    () => new Response('<html>Not Found</html>', { status: 404 }),
    () => new Response(null, { status: 404 }),
    notQuotedAnswer([{ symbol: 'ALAB', reason: 'no_quote_baseline' }], 'UNAVAILABLE'),
    notQuotedAnswer([{ symbol: 'OTHER', reason: 'not_found' }]),
    notQuotedAnswer([{ symbol: 'ALAB', reason: 'upstream_error' }]),
    notQuotedAnswer('ALAB'),
    () => Response.json({ error: { code: 'UNAVAILABLE', message: 'down' } }, { status: 502 }),
  ]) {
    saved.length = 0;
    holds.length = 0;
    snapshotAnswer = answer;
    await auditStockQuotes(db, {
      snapshotUrl: 'https://snapshots.test/api/stocks/snapshots',
      symbols: ['ALAB'],
      timeoutMs: 1000,
      notQuotedCooldownMs: 86_400_000,
    });
    assert.equal(saved[0]?.details.reason, 'snapshot_unavailable');
    assert.deepEqual(holds, []);
  }
});

test('without a cooldown option a no-quote answer is recorded but never held', async () => {
  snapshotAnswer = notQuotedAnswer([{ symbol: 'ALAB', reason: 'not_found' }]);
  assert.equal((await audit()).unavailable, 1);
  assert.equal(saved[0]?.details.reason, 'snapshot_not_quoted');
  assert.deepEqual(holds, []);
});
