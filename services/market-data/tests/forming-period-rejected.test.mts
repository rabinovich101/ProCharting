import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fetchStockCandlesWithProvider } from '../src/upstream/stocks.ts';

// CMI, week of 2026-10-19, as Yahoo and SIP served it. Yahoo's Monday row opened at the
// opening print but took its high from later prints, so it is impossible (high < open); on the
// week's first session the 1wk row is that same row. Yahoo's own 09:30 minute reached 536.59.

type Bar = [open: number, high: number, low: number, close: number, volume: number];
type Row = [time: number, bar: Bar | null];

const utc = (iso: string) => Date.parse(iso);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const WEEK = utc('2026-10-19T04:00:00Z');
const PREVIOUS_WEEK = utc('2026-10-12T04:00:00Z');
const MONDAY = { start: utc('2026-10-19T13:30:00Z'), end: utc('2026-10-19T20:00:00Z') };
const TUESDAY = { start: utc('2026-10-20T13:30:00Z'), end: utc('2026-10-20T20:00:00Z') };
const FRIDAY_OPEN = utc('2026-10-16T13:30:00Z');

const YAHOO_PREVIOUS_WEEK: Bar = [522.93, 539.99, 513.24, 531.33, 6_271_100];
const YAHOO_FRIDAY: Bar = [529.98, 539.99, 527.1, 531.33, 1_255_500];
const YAHOO_MONDAY: Bar = [536.15, 535.495, 521.39, 522.13, 1_229_909];
const SIP_FRIDAY: Bar = [529.98, 539.99, 527.095, 531.33, 1_256_326];
const SIP_MONDAY: Bar = [536.15, 536.59, 521.39, 522.13, 1_231_123];
const TUESDAY_BAR: Bar = [523, 528, 520, 525, 900_000];

// Monday's first three minutes and a later one: the fold's high is the opening minute's.
const MONDAY_MINUTES: Row[] = [
  [MONDAY.start, [536.15, 536.59, 534.08, 535.495, 10_658]],
  [MONDAY.start + MINUTE, [535.49, 535.49, 532.39, 534.17, 813]],
  [MONDAY.start + 2 * MINUTE, [533, 534.34, 531.65, 531.65, 2_107]],
  [MONDAY.start + 75 * MINUTE, [522.5, 522.6, 521.39, 522.4, 3_000]],
];
const MONDAY_FOLD: Bar = [536.15, 536.59, 521.39, 522.4, 16_578];

interface Session {
  start: number;
  end: number;
}

interface Fixture {
  now: number;
  /** The session Yahoo's meta names, and its last trade. */
  session: Session;
  quoteTime: number;
  periods: Row[];
  days: Row[];
  minutes?: Row[];
  /** SIP daily bars by New York date. */
  sipDays?: [date: string, bar: Bar][];
  alpaca?: boolean;
  /** An Alpaca data-host failure. */
  alpacaBarsStatus?: number;
}

const chart = (fixture: Fixture, rows: readonly Row[]) => ({
  chart: {
    result: [
      {
        meta: {
          exchangeTimezoneName: 'America/New_York',
          regularMarketTime: fixture.quoteTime / 1000,
          currentTradingPeriod: {
            regular: {
              start: fixture.session.start / 1000,
              end: fixture.session.end / 1000,
              gmtoffset: -14_400,
              timezone: 'EDT',
            },
          },
        },
        timestamp: rows.map(([time]) => time / 1000),
        indicators: {
          quote: [
            {
              open: rows.map(([, bar]) => bar?.[0] ?? null),
              high: rows.map(([, bar]) => bar?.[1] ?? null),
              low: rows.map(([, bar]) => bar?.[2] ?? null),
              close: rows.map(([, bar]) => bar?.[3] ?? null),
              volume: rows.map(([, bar]) => bar?.[4] ?? null),
            },
          ],
        },
      },
    ],
    error: null,
  },
});

const ALPACA_ENV = [
  'ALPACA_API_KEY',
  'ALPACA_API_KEY_ID',
  'ALPACA_SECRET_KEY',
  'ALPACA_API_SECRET_KEY',
];

/** Serves Yahoo and Alpaca from the fixture, each filtered to the requested range. */
const withProviders = async (fixture: Fixture, run: (requests: string[]) => Promise<void>) => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalEnv = new Map(ALPACA_ENV.map((key) => [key, process.env[key]] as const));
  for (const key of ALPACA_ENV) delete process.env[key];
  if (fixture.alpaca) {
    process.env.ALPACA_API_KEY = 'test-key';
    process.env.ALPACA_SECRET_KEY = 'test-secret';
  }
  const requests: string[] = [];
  Date.now = () => fixture.now;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    const url = new URL(String(input));
    const sipDays = fixture.sipDays ?? [];
    if (url.hostname === 'api.alpaca.markets') {
      requests.push('calendar');
      const start = url.searchParams.get('start') ?? '';
      const end = url.searchParams.get('end') ?? '';
      const sessions = sipDays
        .filter(([date]) => date >= start && date <= end)
        .map(([date]) => ({ date, open: '09:30', close: '16:00' }));
      return new Response(JSON.stringify(sessions), { status: 200 });
    }
    if (url.hostname === 'data.alpaca.markets') {
      requests.push(url.searchParams.get('timeframe') ?? 'bars');
      if (fixture.alpacaBarsStatus !== undefined) {
        return new Response('{"message":"unavailable"}', { status: fixture.alpacaBarsStatus });
      }
      const start = Date.parse(url.searchParams.get('start') ?? '');
      const end = Date.parse(url.searchParams.get('end') ?? '');
      const midnight = (date: string) => `${date}T${date < '2026-11-01' ? '04' : '05'}:00:00Z`;
      const bars = sipDays
        .map(([date, [o, h, l, c, v]]) => ({ t: midnight(date), o, h, l, c, v }))
        .filter((bar) => Date.parse(bar.t) >= start && Date.parse(bar.t) <= end)
        .reverse();
      return new Response(JSON.stringify({ bars, next_page_token: null }), { status: 200 });
    }
    const interval = url.searchParams.get('interval') ?? '';
    requests.push(interval);
    const from = Number(url.searchParams.get('period1')) * 1000;
    const to = Number(url.searchParams.get('period2')) * 1000;
    const rows =
      interval === '1m'
        ? (fixture.minutes ?? [])
        : interval === '1d'
          ? fixture.days
          : fixture.periods;
    // Yahoo stamps the live period row at the quote time, which can be after period2.
    const inRange = rows.filter(
      ([time]) => time >= from && (time <= to || interval === '1wk' || interval === '1mo'),
    );
    return new Response(JSON.stringify(chart(fixture, inRange)), { status: 200 });
  }) as typeof fetch;
  try {
    await run(requests);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

const sourced = (time: number, [open, high, low, close, volume]: Bar) => ({
  time,
  open,
  high,
  low,
  close,
  volume,
  sourceProvider: 'yahoo',
});

/** The live tail's whole-fetch budget (`liveTailFetchTimeoutMs`). */
const LIVE_TAIL_TIMEOUT_MS = 8_000;

const weeks = (fixture: Fixture, startTime = WEEK) =>
  fetchStockCandlesWithProvider('CMI', '1w', startTime, fixture.now, 10, LIVE_TAIL_TIMEOUT_MS);

const MONDAY_IN_SESSION: Fixture = {
  now: MONDAY.start + 76 * MINUTE + 9_000,
  session: MONDAY,
  quoteTime: MONDAY.start + 76 * MINUTE,
  periods: [
    [PREVIOUS_WEEK, YAHOO_PREVIOUS_WEEK],
    [WEEK, YAHOO_MONDAY],
  ],
  days: [
    [FRIDAY_OPEN, YAHOO_FRIDAY],
    [MONDAY.start, YAHOO_MONDAY],
  ],
  minutes: MONDAY_MINUTES,
};

test("an impossible first-session week is rebuilt from the session's minute fold", async () => {
  await withProviders(MONDAY_IN_SESSION, async (requests) => {
    const result = await weeks(MONDAY_IN_SESSION);
    assert.deepEqual(requests, ['1wk', '1d', '1m']);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.candles, [sourced(WEEK, MONDAY_FOLD)]);
  });
});

test('an impossible week in the minutes after the close is rebuilt before SIP settles', async () => {
  const fixture: Fixture = {
    ...MONDAY_IN_SESSION,
    now: MONDAY.end + 5 * MINUTE,
    quoteTime: MONDAY.end,
    sipDays: [
      ['2026-10-16', SIP_FRIDAY],
      ['2026-10-19', SIP_MONDAY],
    ],
    alpaca: true,
  };
  await withProviders(fixture, async () => {
    const result = await weeks(fixture);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.candles, [sourced(WEEK, MONDAY_FOLD)]);
  });
});

const MONDAY_EVENING: Fixture = {
  ...MONDAY_IN_SESSION,
  // 2026-10-19 20:43Z, when the chart showed last week's 531.33 against a 522.13 quote.
  now: utc('2026-10-19T20:43:00Z'),
  quoteTime: MONDAY.end,
  sipDays: [
    ['2026-10-16', SIP_FRIDAY],
    ['2026-10-19', SIP_MONDAY],
  ],
  alpaca: true,
};

test("once SIP settles the session, an impossible week is the lake's verified SIP day", async () => {
  await withProviders(MONDAY_EVENING, async (requests) => {
    const result = await weeks(MONDAY_EVENING);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.candles, [sourced(WEEK, SIP_MONDAY)]);
    assert.ok(requests.includes('1Day'), 'the days came from the persistence request');
  });
});

test("the rebuild does not depend on the session Yahoo's meta names", async () => {
  // Overnight Yahoo can already name the next session; the rejected week still needs its days.
  const fixture: Fixture = { ...MONDAY_EVENING, session: TUESDAY };
  await withProviders(fixture, async () => {
    const result = await weeks(fixture);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.candles, [sourced(WEEK, SIP_MONDAY)]);
  });
});

test("a later session's week takes SIP's settled days and today's row at the week anchor", async () => {
  const now = TUESDAY.start + 30 * MINUTE;
  const fixture: Fixture = {
    now,
    session: TUESDAY,
    quoteTime: now - MINUTE,
    // Yahoo's settled part is Monday's impossible row; its live row is today's.
    periods: [
      [PREVIOUS_WEEK, YAHOO_PREVIOUS_WEEK],
      [WEEK, YAHOO_MONDAY],
      [now - MINUTE, TUESDAY_BAR],
    ],
    days: [
      [FRIDAY_OPEN, YAHOO_FRIDAY],
      [MONDAY.start, YAHOO_MONDAY],
      [TUESDAY.start, TUESDAY_BAR],
    ],
    sipDays: [
      ['2026-10-16', SIP_FRIDAY],
      ['2026-10-19', SIP_MONDAY],
    ],
    alpaca: true,
  };
  await withProviders(fixture, async () => {
    const result = await weeks(fixture);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.candles, [
      sourced(WEEK, [536.15, 536.59, 520, 525, 1_231_123 + 900_000]),
    ]);
  });
});

test('an impossible first-session month is rebuilt the same way', async () => {
  const shift = utc('2026-06-01T13:30:00Z') - MONDAY.start;
  const month = utc('2026-06-01T04:00:00Z');
  const session = { start: MONDAY.start + shift, end: MONDAY.end + shift };
  const fixture: Fixture = {
    now: MONDAY_IN_SESSION.now + shift,
    session,
    quoteTime: MONDAY_IN_SESSION.quoteTime + shift,
    periods: [
      [utc('2026-05-01T04:00:00Z'), YAHOO_PREVIOUS_WEEK],
      [month, YAHOO_MONDAY],
    ],
    days: [
      [utc('2026-05-29T13:30:00Z'), YAHOO_FRIDAY],
      [session.start, YAHOO_MONDAY],
    ],
    minutes: MONDAY_MINUTES.map(([time, bar]) => [time + shift, bar]),
  };
  await withProviders(fixture, async (requests) => {
    const result = await fetchStockCandlesWithProvider(
      'CMI',
      '1M',
      month,
      fixture.now,
      10,
      LIVE_TAIL_TIMEOUT_MS,
    );
    assert.deepEqual(requests, ['1mo', '1d', '1m']);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.candles, [sourced(month, MONDAY_FOLD)]);
  });
});

test("a month that an old quote makes impossible is rebuilt from SIP's days", async () => {
  // NXTC on 2026-12-24. Yahoo's December stayed on the price from before a 1:3 split, and so did the quote of
  // 2026-12-11 but for its close. Without the quote the month would be valid, at a third of its price.
  const month = utc('2026-12-01T05:00:00Z');
  const quoteTime = utc('2026-12-11T21:00:00Z');
  const quote: Row = [quoteTime, [7, 7.65, 7, 21.06, 72_485]];
  const fixture: Fixture = {
    now: utc('2026-12-24T15:08:00Z'),
    session: { start: utc('2026-12-24T14:30:00Z'), end: utc('2026-12-24T18:00:00Z') },
    quoteTime,
    periods: [[month, [7.06, 9.02, 6.1, 7.02, 339_278]], quote],
    days: [quote],
    sipDays: [
      ['2026-12-01', [20.2, 21.9, 19.35, 20.76, 9_680]],
      ['2026-12-08', [24.5, 24.62, 18.3, 19.35, 19_800]],
      ['2026-12-11', [21.5, 22.95, 21, 21.06, 24_167]],
    ],
    alpaca: true,
  };
  await withProviders(fixture, async () => {
    const result = await fetchStockCandlesWithProvider(
      'NXTC',
      '1M',
      month,
      fixture.now,
      10,
      LIVE_TAIL_TIMEOUT_MS,
    );
    assert.deepEqual(
      result.candles.map(({ open, high, low, close, volume }) => [open, high, low, close, volume]),
      [[20.2, 24.62, 18.3, 21.06, 53_647]],
    );
  });
});

test('without SIP an impossible settled day leaves the week degraded and unchanged', async () => {
  const fixture: Fixture = { ...MONDAY_EVENING, alpaca: false };
  await withProviders(fixture, async (requests) => {
    const result = await weeks(fixture);
    assert.deepEqual(requests, ['1wk', '1d']);
    assert.equal(result.degraded, true);
    // Nothing replaces Yahoo's row; the persistence boundary rejects it.
    assert.deepEqual(result.candles, [sourced(WEEK, YAHOO_MONDAY)]);
  });
});

test("a week missing the last trade's session is not written", async () => {
  // Tuesday's row is a null placeholder and its minute fold failed: Monday alone is not the week.
  const now = TUESDAY.start + 30 * MINUTE;
  const fixture: Fixture = {
    now,
    session: TUESDAY,
    quoteTime: now - MINUTE,
    periods: [[WEEK, YAHOO_MONDAY]],
    days: [
      [MONDAY.start, YAHOO_MONDAY],
      [TUESDAY.start, null],
    ],
    minutes: [],
    sipDays: [['2026-10-19', SIP_MONDAY]],
    alpaca: true,
  };
  await withProviders(fixture, async () => {
    const result = await weeks(fixture);
    assert.equal(result.degraded, true);
    assert.deepEqual(result.candles, [sourced(WEEK, YAHOO_MONDAY)]);
  });
});

test('an impossible settled week costs no extra request', async () => {
  const fixture: Fixture = {
    ...MONDAY_IN_SESSION,
    periods: [
      [PREVIOUS_WEEK, [531.5, 530, 513.24, 531.33, 6_271_100]],
      [WEEK, SIP_MONDAY],
    ],
  };
  await withProviders(fixture, async (requests) => {
    const result = await weeks(fixture, PREVIOUS_WEEK);
    assert.deepEqual(requests, ['1wk']);
    assert.equal(result.degraded, false);
  });
});

test('a window that ends before the forming week costs no extra request', async () => {
  const fixture = MONDAY_IN_SESSION;
  await withProviders(fixture, async (requests) => {
    const result = await fetchStockCandlesWithProvider(
      'CMI',
      '1w',
      PREVIOUS_WEEK - 7 * DAY,
      PREVIOUS_WEEK,
      10,
      LIVE_TAIL_TIMEOUT_MS,
    );
    assert.deepEqual(requests, ['1wk']);
    assert.deepEqual(result.candles, [sourced(PREVIOUS_WEEK, YAHOO_PREVIOUS_WEEK)]);
  });
});

test('too little budget left skips the rebuild and reports it degraded', async () => {
  await withProviders(MONDAY_IN_SESSION, async (requests) => {
    const result = await fetchStockCandlesWithProvider(
      'CMI',
      '1w',
      WEEK,
      MONDAY_IN_SESSION.now,
      10,
      2_000,
    );
    assert.deepEqual(requests, ['1wk']);
    assert.equal(result.degraded, true);
  });
});

// Tuesday in session with Yahoo's Monday 1d row a null placeholder: the days alone cannot show
// that Monday traded, so a week built from Tuesday would lose Monday's open, high and volume.
const TUESDAY_MONDAY_MISSING = (overrides: Partial<Fixture>): Fixture => {
  const now = TUESDAY.start + 30 * MINUTE;
  return {
    now,
    session: TUESDAY,
    quoteTime: now - MINUTE,
    periods: [
      [WEEK, YAHOO_MONDAY],
      [now - MINUTE, TUESDAY_BAR],
    ],
    days: [
      [MONDAY.start, null],
      [TUESDAY.start, TUESDAY_BAR],
    ],
    ...overrides,
  };
};
const MERGED_IMPOSSIBLE_WEEK: Bar = [536.15, 535.495, 520, 525, 1_229_909 + 900_000];

test('without SIP a week whose earlier session is missing from the days is not written', async () => {
  const fixture = TUESDAY_MONDAY_MISSING({ alpaca: false });
  await withProviders(fixture, async (requests) => {
    const result = await weeks(fixture);
    assert.deepEqual(requests, ['1wk', '1d']);
    assert.equal(result.degraded, true);
    assert.deepEqual(result.candles, [sourced(WEEK, MERGED_IMPOSSIBLE_WEEK)]);
  });
});

test('a failed SIP leg leaves a week missing an earlier session unwritten', async () => {
  const fixture = TUESDAY_MONDAY_MISSING({
    alpaca: true,
    alpacaBarsStatus: 500,
    sipDays: [['2026-10-19', SIP_MONDAY]],
  });
  await withProviders(fixture, async () => {
    const result = await weeks(fixture);
    assert.equal(result.degraded, true);
    assert.deepEqual(result.candles, [sourced(WEEK, MERGED_IMPOSSIBLE_WEEK)]);
  });
});

test('SIP fills a settled session Yahoo serves as a null placeholder', async () => {
  const fixture = TUESDAY_MONDAY_MISSING({ alpaca: true, sipDays: [['2026-10-19', SIP_MONDAY]] });
  await withProviders(fixture, async () => {
    const result = await weeks(fixture);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.candles, [
      sourced(WEEK, [536.15, 536.59, 520, 525, 1_231_123 + 900_000]),
    ]);
  });
});

test('a later session that trades above the impossible open leaves the merged week as it is', async () => {
  // Without SIP the rebuild could not replace Monday, and the merged week is valid anyway.
  const tuesday: Bar = [523, 540, 520, 538, 900_000];
  const fixture = TUESDAY_MONDAY_MISSING({
    alpaca: false,
    periods: [
      [WEEK, YAHOO_MONDAY],
      [TUESDAY.start + 29 * MINUTE, tuesday],
    ],
  });
  await withProviders(fixture, async (requests) => {
    const result = await weeks(fixture);
    assert.deepEqual(requests, ['1wk']);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.candles, [sourced(WEEK, [536.15, 540, 520, 538, 1_229_909 + 900_000])]);
  });
});

// First sessions whose period key is not a trading day: Yahoo keys a month at the 1st and a week
// at Monday whatever traded, so the key cannot show which sessions the period holds.
const shiftedFirstSession = (session: Session, overrides: Partial<Fixture>): Fixture => {
  const shift = session.start - MONDAY.start;
  return {
    now: MONDAY_IN_SESSION.now + shift,
    session,
    quoteTime: MONDAY_IN_SESSION.quoteTime + shift,
    periods: [],
    days: [[session.start, YAHOO_MONDAY]],
    minutes: MONDAY_MINUTES.map(([time, bar]) => [time + shift, bar]),
    ...overrides,
  };
};

for (const alpaca of [false, true]) {
  test(`a month that starts on a Sunday is rebuilt on its first session${alpaca ? ' with SIP' : ''}`, async () => {
    // Monday 2026-11-02, the first session after the switch to EST.
    const session = { start: utc('2026-11-02T14:30:00Z'), end: utc('2026-11-02T21:00:00Z') };
    const month = utc('2026-11-01T04:00:00Z');
    const fixture = shiftedFirstSession(session, {
      periods: [[month, YAHOO_MONDAY]],
      alpaca,
      sipDays: [['2026-10-30', SIP_FRIDAY]],
    });
    await withProviders(fixture, async () => {
      const result = await fetchStockCandlesWithProvider(
        'CMI',
        '1M',
        month,
        fixture.now,
        10,
        LIVE_TAIL_TIMEOUT_MS,
      );
      assert.equal(result.degraded, false);
      assert.deepEqual(result.candles, [sourced(month, MONDAY_FOLD)]);
    });
  });
}

test("a holiday Monday's week is rebuilt on its Tuesday first session", async () => {
  // Labor Day 2026-09-07: Yahoo keys the week at that Monday.
  const session = { start: utc('2026-09-08T13:30:00Z'), end: utc('2026-09-08T20:00:00Z') };
  const week = utc('2026-09-07T04:00:00Z');
  const fixture = shiftedFirstSession(session, {
    periods: [[week, YAHOO_MONDAY]],
    alpaca: true,
    sipDays: [['2026-09-04', SIP_FRIDAY]],
  });
  await withProviders(fixture, async () => {
    const result = await weeks(fixture, week);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.candles, [sourced(week, MONDAY_FOLD)]);
  });
});

test('a failed SIP leg still rebuilds a first session, and says it was degraded', async () => {
  // SIP has nothing to add before the session settles; its failure costs only the verdict.
  const fixture: Fixture = { ...MONDAY_IN_SESSION, alpaca: true, alpacaBarsStatus: 500 };
  await withProviders(fixture, async () => {
    const result = await weeks(fixture);
    assert.equal(result.degraded, true);
    assert.deepEqual(result.candles, [sourced(WEEK, MONDAY_FOLD)]);
  });
});

test('a first session whose day row is still a null placeholder is rebuilt from its minutes', async () => {
  // The daily request reaches back past the period, so the placeholder is not a lone row.
  const fixture: Fixture = {
    ...MONDAY_IN_SESSION,
    days: [
      [FRIDAY_OPEN, YAHOO_FRIDAY],
      [MONDAY.start, null],
    ],
  };
  await withProviders(fixture, async (requests) => {
    const result = await weeks(fixture);
    assert.deepEqual(requests, ['1wk', '1d', '1m']);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.candles, [sourced(WEEK, MONDAY_FOLD)]);
  });
});
