import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  fetchStockCandlesForPersistence,
  fetchStockCandlesWithProvider,
  hasInventedYahooSplit,
  selectProvenDays,
} from '../src/upstream/stocks.ts';

type Ohlcv = [open: number, high: number, low: number, close: number, volume: number];
/** New York date, SIP's daily bar, Yahoo's; null where the provider has no row. */
type SessionRow = [date: string, sip: Ohlcv | null, yahoo: Ohlcv | null];

// FGL as Alpaca (`adjustment=split,spin-off`) and Yahoo served it on 2026-12-22. TradingView agrees
// with Yahoo: there was no 1:10 split on 2026-11-30.
const FGL: SessionRow[] = [
  ['2026-11-16', [9.71, 14.9, 7.1, 10.2, 1778429], [0.971, 1.49, 0.71, 1.02, 17784200]],
  ['2026-11-17', [7.855, 8.1, 5, 7.187, 61386], [0.786, 0.81, 0.5, 0.719, 613900]],
  ['2026-11-18', [6, 6.8, 5.102, 6.4, 51365], [0.6, 0.68, 0.51, 0.64, 510400]],
  ['2026-11-19', [6.104, 6.488, 5.593, 6.055, 20497], [0.61, 0.649, 0.559, 0.606, 201400]],
  ['2026-11-20', [5.553, 5.842, 3.3, 4.589, 24779], [0.555, 0.584, 0.33, 0.459, 247800]],
  ['2026-11-23', [4.8, 4.966, 4.301, 4.401, 10097], [0.48, 0.497, 0.43, 0.44, 97300]],
  ['2026-11-24', [6.604, 7.471, 5.733, 6.3, 10374148], [0.66, 0.747, 0.573, 0.63, 103741400]],
  ['2026-11-25', [6.218, 6.999, 6.023, 6.999, 154926], [0.622, 0.7, 0.602, 0.7, 1549300]],
  ['2026-11-27', [6.506, 6.8, 6.5, 6.799, 27305], [0.651, 0.68, 0.65, 0.68, 273100]],
  ['2026-11-30', [0.6762, 0.6777, 0.5, 0.5401, 253029], [0.676, 0.678, 0.5, 0.54, 248300]],
  ['2026-12-01', [0.5374, 0.5481, 0.5, 0.5481, 140017], [0.537, 0.548, 0.5, 0.548, 138000]],
  ['2026-12-02', [0.5294, 0.5498, 0.5113, 0.5255, 3442399], [0.529, 0.55, 0.511, 0.526, 3442400]],
  ['2026-12-03', [1.05, 1.47, 0.9219, 1.17, 175414121], [1.05, 1.47, 0.922, 1.17, 175413600]],
  ['2026-12-04', [0.85, 2.16, 0.73, 1.93, 12842842], [0.85, 2.16, 0.73, 1.93, 12842700]],
];
const FGL_WEEKS: [string, ...Ohlcv][] = [
  ['2026-11-16T05:00:00Z', 0.971, 1.49, 0.33, 0.459, 19357700],
  ['2026-11-23T05:00:00Z', 0.48, 0.747, 0.43, 0.68, 105661100],
  ['2026-11-30T05:00:00Z', 0.676, 2.16, 0.5, 1.93, 192085000],
];
// CAN: Yahoo had not applied the 1:25 split of 2026-12-04 to its older rows.
const CAN: SessionRow[] = [
  ['2026-11-25', [2.998, 3.15, 2.95, 3.118, 100], [0.12, 0.126, 0.118, 0.125, 2500]],
  ['2026-11-27', [3.25, 3.404, 3.025, 3.23, 100], [0.13, 0.136, 0.121, 0.129, 2500]],
  ['2026-11-30', [3.205, 3.225, 3, 3.065, 100], [0.128, 0.129, 0.12, 0.123, 2500]],
  ['2026-12-01', [3.023, 3.375, 3.02, 3.265, 100], [0.121, 0.135, 0.121, 0.131, 2500]],
  ['2026-12-02', [3.17, 3.325, 3.06, 3.218, 100], null],
  ['2026-12-03', [2.8, 3.035, 2.8, 2.89, 100], null],
  ['2026-12-04', [2.55, 3.59, 1.9, 2.54, 100], [2.55, 3.59, 1.9, 2.54, 100]],
  ['2026-12-07', [2.3, 2.4, 1.7, 1.95, 100], [2.3, 2.4, 1.7, 1.95, 100]],
];

const at = (date: string): number => Date.parse(`${date}T14:30:00Z`);

/**
 * Answers the calendar, SIP daily and Yahoo daily and weekly requests with the rows of their
 * range, and fails the requests `refuse` names.
 */
const withProviders = async (
  scenario: {
    now: string;
    sessions: readonly SessionRow[];
    weeks?: readonly [string, ...Ohlcv][];
    splits?: Record<string, [numerator: number, denominator: number]>;
    refuse?: (url: URL) => boolean;
  },
  run: (requests: URL[]) => Promise<void>,
): Promise<void> => {
  const original = {
    fetch: globalThis.fetch,
    now: Date.now,
    key: process.env.ALPACA_API_KEY,
    secret: process.env.ALPACA_SECRET_KEY,
  };
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  const now = Date.parse(scenario.now);
  Date.now = () => now;
  const requests: URL[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    requests.push(url);
    if (scenario.refuse?.(url)) return json({ message: 'unavailable' }, 503);
    if (url.hostname === 'api.alpaca.markets') {
      return json(scenario.sessions.map(([date]) => ({ date, open: '09:30', close: '16:00' })));
    }
    if (url.hostname === 'data.alpaca.markets') {
      assert.equal(url.searchParams.get('timeframe'), '1Day');
      const [start, end] = ['start', 'end'].map((name) => Date.parse(url.searchParams.get(name)!));
      const bars = scenario.sessions.flatMap(([date, sip]) => {
        const time = `${date}T05:00:00Z`;
        if (!sip || Date.parse(time) < start || Date.parse(time) > end) return [];
        const [o, h, l, c, v] = sip;
        return [{ t: time, o, h, l, c, v }];
      });
      return json({ bars, next_page_token: null });
    }
    const [from, to] = ['period1', 'period2'].map(
      (name) => Number(url.searchParams.get(name)) * 1000,
    );
    const rows = (
      url.searchParams.get('interval') === '1wk'
        ? (scenario.weeks ?? []).map(([time, ...values]) => ({ time: Date.parse(time), values }))
        : scenario.sessions.flatMap(([date, , yahoo]) =>
            yahoo ? [{ time: at(date), values: yahoo }] : [],
          )
    ).filter(({ time }) => time >= from && time <= to);
    const column = (index: number) => rows.map(({ values }) => values[index]);
    return json({
      chart: {
        result: [
          {
            meta: { exchangeTimezoneName: 'America/New_York' },
            events: {
              splits: Object.fromEntries(
                Object.entries(scenario.splits ?? {}).map(([date, [numerator, denominator]]) => [
                  at(date) / 1000,
                  { date: at(date) / 1000, numerator, denominator },
                ]),
              ),
            },
            timestamp: rows.map(({ time }) => time / 1000),
            indicators: {
              quote: [
                {
                  open: column(0),
                  high: column(1),
                  low: column(2),
                  close: column(3),
                  volume: column(4),
                },
              ],
            },
          },
        ],
        error: null,
      },
    });
  }) as typeof fetch;
  try {
    await run(requests);
  } finally {
    globalThis.fetch = original.fetch;
    Date.now = original.now;
    if (original.key === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = original.key;
    if (original.secret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = original.secret;
  }
};

/** Daily bars requests to SIP and to Yahoo. */
const dailyRequests = (requests: readonly URL[]): { sip: number; yahoo: number } => ({
  sip: requests.filter((url) => url.hostname === 'data.alpaca.markets').length,
  yahoo: requests.filter((url) => url.searchParams.get('interval') === '1d').length,
});
/** One settled session, the way the stored-basis probe asks for it. */
const fetchSession = (symbol: string, date: string) =>
  fetchStockCandlesForPersistence(symbol, '1d', at(date), at(date), 10_000, 5_000);
const brief = (candles: readonly { time: number; close: number; sourceProvider?: string }[]) =>
  candles.map(({ time, close, sourceProvider }) => [
    new Date(time).toISOString().slice(0, 10),
    close,
    sourceProvider,
  ]);

test('one session before a split SIP invented is served from Yahoo', async () => {
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions: FGL }, async (requests) => {
    const result = await fetchSession('FGLA', '2026-11-20');
    assert.deepEqual(brief(result.candles), [['2026-11-20', 0.459, 'yahoo']]);
    assert.deepEqual([...result.refusedSipTimes!], [at('2026-11-20')]);
    assert.equal(result.degraded, false);
    // The session, then everything from two weeks before it: the changeover is after the window.
    assert.deepEqual(dailyRequests(requests), { sip: 2, yahoo: 2 });
    // Asked again within minutes, as a charted series is, the second pair is not repeated.
    await fetchSession('FGLA', '2026-11-20');
    assert.deepEqual(dailyRequests(requests), { sip: 3, yahoo: 3 });
  });
});

test('one session before a split only Yahoo misses is served from SIP', async () => {
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions: CAN }, async () => {
    const result = await fetchSession('CAN', '2026-11-27');
    assert.deepEqual(brief(result.candles), [['2026-11-27', 3.23, 'alpaca_sip']]);
    assert.equal(result.candles[0]!.isUnproven, undefined);
    assert.equal(result.refusedSipTimes!.size, 0);
  });
});

test('sessions both providers agree on cost no second request', async () => {
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions: FGL }, async (requests) => {
    const result = await fetchSession('FGLB', '2026-12-02');
    assert.deepEqual(brief(result.candles), [['2026-12-02', 0.5255, 'alpaca_sip']]);
    assert.deepEqual(dailyRequests(requests), { sip: 1, yahoo: 1 });
  });
});

test('the newest session Yahoo serves hours late costs no second request', async () => {
  // The nightly sweep asks for a day or two of every stock around 00:00Z, before Yahoo has the day.
  const sessions = FGL.map(
    ([date, sip, yahoo]): SessionRow => [date, sip, date === '2026-12-04' ? null : yahoo],
  );
  const now = Date.parse('2026-12-05T01:00:00Z');
  await withProviders({ now: '2026-12-05T01:00:00Z', sessions }, async (requests) => {
    // The day before it agrees, and speaks for it. A window of the newest session alone, as for a
    // stock that did not trade the day before, asks for the older ones.
    for (const [date, pairs] of [
      ['2026-12-03', 1],
      ['2026-12-04', 2],
    ] as const) {
      const before = dailyRequests(requests);
      const result = await fetchStockCandlesForPersistence(
        'FGLJ',
        '1d',
        at(date),
        now,
        10_000,
        5_000,
      );
      const newest = result.candles.at(-1)!;
      assert.deepEqual(brief([newest]), [['2026-12-04', 1.93, 'alpaca_sip']]);
      assert.equal(newest.isUnproven, undefined);
      const after = dailyRequests(requests);
      assert.deepEqual([after.sip - before.sip, after.yahoo - before.yahoo], [pairs, pairs]);
    }
  });
  // Only the newest one: a changeover can hide behind an older session Yahoo lacks.
  const withHole = sessions.map(
    ([date, sip, yahoo]): SessionRow => [date, sip, date === '2026-12-01' ? null : yahoo],
  );
  await withProviders({ now: '2026-12-05T01:00:00Z', sessions: withHole }, async (requests) => {
    await fetchStockCandlesForPersistence('FGLO', '1d', at('2026-12-01'), now, 10_000, 5_000);
    assert.deepEqual(dailyRequests(requests), { sip: 2, yahoo: 2 });
  });
});

test('the evening before a split only Alpaca lists, its newest session is unproven', async () => {
  // Alpaca has restated every session up to 2026-12-04 for a 1:10 split on 12-07. Yahoo has dropped
  // 12-04 for the night, so Alpaca alone has that day.
  const sessions = FGL.filter(([date]) => date >= '2026-11-30').map(
    ([date, sip, yahoo]): SessionRow => {
      const [open, high, low, close, volume] = sip!;
      return [
        date,
        [open * 10, high * 10, low * 10, close * 10, volume / 10],
        date === '2026-12-04' ? null : yahoo,
      ];
    },
  );
  await withProviders({ now: '2026-12-05T01:00:00Z', sessions }, async () => {
    for (const date of ['2026-12-04', '2026-11-30']) {
      const { candles } = await fetchStockCandlesForPersistence(
        'FGLN',
        '1d',
        at(date),
        Date.now(),
        10_000,
        5_000,
      );
      assert.ok(candles.length > 0 && candles.every((candle) => candle.isUnproven), date);
    }
  });
});

test('a newest session no other one of its window speaks for is checked', async () => {
  // SIP restated a day no trade has followed on SIP, for a split that did not happen. Yahoo lacks
  // that day and has the next one.
  const sessions: SessionRow[] = [
    ['2026-12-01', [51, 51.5, 50, 51.2, 100], [5.1, 5.15, 5, 5.12, 1000]],
    ['2026-12-02', [51, 51.5, 50, 51.1, 100], [5.1, 5.15, 5, 5.11, 1000]],
    ['2026-12-03', [51, 51.5, 50, 51.3, 100], [5.1, 5.15, 5, 5.13, 1000]],
    ['2026-12-14', [51, 51.5, 50, 51, 100], null],
    ['2026-12-18', null, [5.1, 5.15, 5, 5.1, 1000]],
  ];
  const now = Date.parse('2026-12-22T09:00:00Z');
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions }, async (requests) => {
    const live = await fetchStockCandlesForPersistence(
      'FGLK',
      '1d',
      now - 9 * 86_400_000,
      now,
      10_000,
      5_000,
    );
    assert.deepEqual(
      live.candles.map(({ time, close, isUnproven }) => [time, close, isUnproven ?? false]),
      [
        [at('2026-12-14'), 51, true],
        [at('2026-12-18'), 5.1, false],
      ],
    );
    assert.deepEqual(dailyRequests(requests), { sip: 2, yahoo: 2 });
    // Yahoo contradicts the older days and says nothing about 12-14.
    const older = await fetchSession('FGLK', '2026-12-02');
    assert.equal(older.candles[0]!.isDisputed, true);
    assert.equal(live.candles[0]!.isDisputed, undefined);
  });
});

test('a restatement within minutes of a kept verdict is judged again', async () => {
  // Yahoo lacks one day, so the window needs the second pair of requests, and the verdict is kept
  // for the next polls.
  const right = FGL.map(([date, sip, yahoo]): SessionRow => {
    const factor = date < '2026-11-30' ? 10 : 1;
    const [open, high, low, close, volume] = sip!;
    const row: Ohlcv = [open / factor, high / factor, low / factor, close / factor, volume];
    return [date, row, date === '2026-12-02' ? null : yahoo];
  });
  const restated = right.map(([date, , yahoo], index): SessionRow => [date, FGL[index][1], yahoo]);
  const window = [at('2026-11-23'), at('2026-12-03')] as const;
  const read = () => fetchStockCandlesForPersistence('FGLL', '1d', ...window, 10_000, 5_000);
  await withProviders({ now: '2026-12-04T12:00:00Z', sessions: right }, async (requests) => {
    assert.equal((await read()).refusedSipTimes!.size, 0);
    await read();
    assert.deepEqual(dailyRequests(requests), { sip: 3, yahoo: 3 });
  });
  await withProviders({ now: '2026-12-04T12:01:00Z', sessions: restated }, async () => {
    const result = await read();
    assert.deepEqual(
      [...result.refusedSipTimes!],
      ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-27'].map(at),
    );
  });
});

test("a session only SIP serves on a refused basis is left out, and Yahoo's later rows refuse it", async () => {
  // Alpaca also repeats a price without volume for FGL's days before its listing.
  const sessions: SessionRow[] = [['2026-11-13', [96, 96, 96, 96, 0], null], ...FGL];
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions }, async () => {
    const result = await fetchSession('FGLC', '2026-11-13');
    assert.deepEqual(result.candles, []);
    assert.deepEqual([...result.refusedSipTimes!], [at('2026-11-13')]);
  });
});

test("SIP's sessions from before Yahoo's first row are unproven, however well the later ones agree", async () => {
  // Yahoo cuts the history of a stock that leaves its exchange. The rows it keeps are right, and so are
  // SIP's of the same days. SIP's false split lies before them.
  const cut = FGL.map(
    ([date, sip, yahoo]): SessionRow => [date, sip, date < '2026-12-01' ? null : yahoo],
  );
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions: cut }, async () => {
    for (const [symbol, from, to] of [
      ['FGLX', '2026-11-16', '2026-11-27'],
      ['FGLY', '2026-11-16', '2026-12-04'],
    ] as const) {
      const { candles, refusedSipTimes, degraded } = await fetchStockCandlesForPersistence(
        symbol,
        '1d',
        at(from),
        at(to),
        10_000,
        5_000,
      );
      assert.deepEqual(
        candles.map(({ time, isUnproven, isDisputed }) => [time, isUnproven, isDisputed]),
        cut
          .filter(([date]) => date <= to)
          .map(([date]) => [at(date), date < '2026-12-01' ? true : undefined, undefined]),
      );
      assert.deepEqual([refusedSipTimes!.size, degraded], [0, false]);
    }
  });
});

test("SIP's sessions from before Yahoo's first row stay refused where SIP is wrong at that row", async () => {
  // LFBE: Yahoo starts 17 days after SIP, and SIP lacks the split that came later. Its first sessions
  // are on the wrong price too, and a month built with them opened at a tenth of its close.
  const late = FGL.map(
    ([date, sip, yahoo]): SessionRow => [date, sip, date < '2026-11-19' ? null : yahoo],
  );
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions: late }, async () => {
    const { candles, refusedSipTimes } = await fetchStockCandlesForPersistence(
      'FGLZ',
      '1d',
      at('2026-11-16'),
      at('2026-11-27'),
      10_000,
      5_000,
    );
    const dates = late.map(([date]) => date).filter((date) => date <= '2026-11-27');
    assert.deepEqual([...refusedSipTimes!], dates.map(at));
    assert.deepEqual(
      candles.map(({ time, sourceProvider, isUnproven }) => [time, sourceProvider, isUnproven]),
      dates.filter((date) => date >= '2026-11-19').map((date) => [at(date), 'yahoo', undefined]),
    );
  });
});

test('SIP rows no second provider could be asked about are marked unproven', async () => {
  const isYahoo = (url: URL) => url.hostname === 'query2.finance.yahoo.com';
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions: FGL, refuse: isYahoo }, async () => {
    const result = await fetchSession('FGLD', '2026-11-20');
    assert.deepEqual(brief(result.candles), [['2026-11-20', 4.589, 'alpaca_sip']]);
    assert.equal(result.candles[0]!.isUnproven, true);
    assert.equal(result.candles[0]!.isDisputed, true, 'Yahoo may contradict it');
    assert.equal(result.degraded, true);
    const live = await fetchStockCandlesForPersistence(
      'FGLD',
      '1d',
      at('2026-12-01'),
      Date.now(),
      10_000,
      5_000,
    );
    assert.ok(live.candles.length > 0 && live.candles.every((candle) => candle.isUnproven));
  });
  // Yahoo answered the session, and then the sessions up to now could not be read.
  let yahooAnswers = 0;
  await withProviders(
    {
      now: '2026-12-22T09:00:00Z',
      sessions: FGL,
      refuse: (url) => isYahoo(url) && (yahooAnswers += 1) > 1,
    },
    async () => {
      const result = await fetchSession('FGLE', '2026-11-20');
      assert.equal(result.candles[0]!.isUnproven, true);
      assert.equal(result.degraded, true);
    },
  );
  // Yahoo answers, and has no row at all: a whole answer, and no second opinion.
  const sipOnly = FGL.map(([date, sip]): SessionRow => [date, sip, null]);
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions: sipOnly }, async () => {
    const result = await fetchSession('FGLH', '2026-11-20');
    assert.deepEqual(brief(result.candles), [['2026-11-20', 4.589, 'alpaca_sip']]);
    assert.equal(result.candles[0]!.isUnproven, true);
    assert.equal(result.candles[0]!.isDisputed, undefined);
    assert.equal(result.degraded, false);
  });
  // The same in a window that reaches now: Yahoo may lack the newest session alone.
  await withProviders({ now: '2026-12-05T12:00:00Z', sessions: sipOnly }, async () => {
    const live = await fetchStockCandlesForPersistence(
      'FGLM',
      '1d',
      at('2026-11-27'),
      Date.now(),
      10_000,
      5_000,
    );
    assert.equal(live.candles.length, 6);
    assert.ok(live.candles.every((candle) => candle.isUnproven));
  });
});

test("the live tail keeps Yahoo's row for a refused session its window alone could not judge", async () => {
  // Eight days back from 2026-12-05 there is one session before the changeover.
  const now = Date.parse('2026-12-05T12:00:00Z');
  await withProviders({ now: '2026-12-05T12:00:00Z', sessions: FGL }, async () => {
    const result = await fetchStockCandlesForPersistence(
      'FGLF',
      '1d',
      now - 8 * 86_400_000,
      now,
      10_000,
      5_000,
    );
    assert.deepEqual(brief(result.candles), [
      ['2026-11-27', 0.68, 'yahoo'],
      ['2026-11-30', 0.5401, 'alpaca_sip'],
      ['2026-12-01', 0.5481, 'alpaca_sip'],
      ['2026-12-02', 0.5255, 'alpaca_sip'],
      ['2026-12-03', 1.17, 'alpaca_sip'],
      ['2026-12-04', 1.93, 'alpaca_sip'],
    ]);
    assert.deepEqual([...result.refusedSipTimes!], [at('2026-11-27')]);
    assert.equal(result.degraded, false);
  });
});

test("a settled week with refused sessions is built from Yahoo's days, not from Yahoo's week", async () => {
  // Yahoo's weekly bar can open at a price its own days do not have (XLE's week of 2024-09-02, at
  // twice the price after a later split).
  const weeks = FGL_WEEKS.map(([time, open, ...rest]): [string, ...Ohlcv] => [
    time,
    open * 2,
    ...rest,
  ]);
  await withProviders({ now: '2026-12-08T12:00:00Z', sessions: FGL, weeks }, async () => {
    const result = await fetchStockCandlesWithProvider(
      'FGLG',
      '1w',
      Date.parse('2026-11-16T05:00:00Z'),
      Date.parse('2026-11-30T05:00:00Z'),
      10,
      8_000,
    );
    // Ranked as SIP, so they replace the stored weeks built from SIP's false days.
    const week = (date: string, open: number, high: number, low: number, close: number) => ({
      time: Date.parse(`${date}T05:00:00Z`),
      open,
      high,
      low,
      close,
      sourceProvider: 'alpaca_sip',
    });
    assert.deepEqual(
      result.candles.map(({ volume: _volume, ...candle }) => candle),
      [
        week('2026-11-16', 0.971, 1.49, 0.33, 0.459),
        week('2026-11-23', 0.48, 0.747, 0.43, 0.68),
        week('2026-11-30', 0.6762, 2.16, 0.5, 1.93),
      ],
    );
    assert.equal(result.refusedSipTimes, undefined);
    assert.equal(result.degraded, false);
  });
});

test('a settled week with an unproven day is unproven', async () => {
  // SIP's false split and one of Yahoo's on the same stock: before the later of them nothing holds.
  const sessions = FGL.map(([date, sip, yahoo]): SessionRow => {
    if (date >= '2026-11-25') return [date, sip, yahoo];
    const [open, high, low, close, volume] = yahoo!;
    return [date, sip, [open / 4, high / 4, low / 4, close / 4, volume * 4]];
  });
  await withProviders({ now: '2026-12-08T12:00:00Z', sessions, weeks: FGL_WEEKS }, async () => {
    const result = await fetchStockCandlesWithProvider(
      'FGLI',
      '1w',
      Date.parse('2026-11-16T05:00:00Z'),
      Date.parse('2026-11-30T05:00:00Z'),
      10,
      8_000,
    );
    // Yahoo holds the days, on another price.
    for (const mark of ['isUnproven', 'isDisputed'] as const) {
      assert.deepEqual(
        result.candles.map((candle) => candle[mark] ?? false),
        [true, true, false],
      );
    }
  });
});

test("a settled window names the days only Yahoo has, where Yahoo's price holds", async () => {
  // GPUS, which SIP serves from 2023-01-03 on. Yahoo rounds its prices to steps of 8,971 dollars, so
  // two of the shared closes are more than 9% apart. 2023-01-06 is made a day without a trade.
  const sessions: SessionRow[] = [
    ['2022-12-29', null, [80_741.6, 98_684.1, 80_741.6, 89_712.9, 7]],
    ['2022-12-30', null, [89_712.9, 116_626.7, 89_712.9, 107_655.4, 15]],
    [
      '2023-01-03',
      [111_208.2, 116_380.7, 100_362.7, 106_369.5, 4],
      [116_626.7, 125_598, 107_655.4, 116_626.7, 7],
    ],
    [
      '2023-01-04',
      [105_785.5, 115_796.7, 105_451.8, 109_289.4, 3],
      [116_626.7, 125_598, 116_626.7, 116_626.7, 6],
    ],
    [
      '2023-01-05',
      [111_708.8, 120_837.4, 108_455.1, 117_298.4, 8],
      [116_626.7, 125_598, 116_626.7, 125_598, 13],
    ],
    ['2023-01-06', null, [125_598, 125_598, 125_598, 125_598, 0]],
    [
      '2023-01-09',
      [111_208.2, 120_969.2, 108_538.6, 114_378.5, 4],
      [116_626.7, 125_598, 116_626.7, 125_598, 7],
    ],
    [
      '2023-01-10',
      [113_043.6, 116_797.8, 108_455.1, 112_543.1, 4],
      [125_598, 125_598, 116_626.7, 116_626.7, 7],
    ],
  ];
  const fetchDays = async (symbol: string, rows: SessionRow[], from: string) => {
    let result: Awaited<ReturnType<typeof fetchStockCandlesWithProvider>> | undefined;
    await withProviders({ now: '2023-01-11T12:00:00Z', sessions: rows }, async () => {
      result = await fetchStockCandlesWithProvider(
        symbol,
        '1d',
        Date.parse(from),
        at('2023-01-10'),
        10_000,
        5_000,
      );
    });
    return result!;
  };
  const names = (candles: readonly { time: number }[] = []) =>
    candles.map(({ time }) => new Date(time).toISOString().slice(5, 10));
  const sipDays = ['01-03', '01-04', '01-05', '01-09', '01-10'];
  const window = await fetchDays('GPUSA', sessions, '2022-12-01T00:00:00Z');
  assert.deepEqual(names(window.candles), sipDays);
  assert.deepEqual(names(window.yahooOnlyDays), ['12-29', '12-30', '01-06']);
  assert.ok(window.yahooOnlyDays?.every(({ sourceProvider }) => sourceProvider === 'yahoo'));

  // A window from before SIP's history serves them all.
  const whole = await fetchDays('GPUSB', sessions, '2020-07-01T00:00:00Z');
  assert.equal(whole.candles.length, sessions.length);
  assert.equal(whole.yahooOnlyDays, undefined);

  // Yahoo invents a split of the last day: its older prices do not hold, and SIP's do.
  const invented = sessions.map(([date, sip, yahoo]): SessionRow => {
    if (date === '2023-01-10') return [date, sip, yahoo];
    const [open, high, low, close, volume] = yahoo!;
    return [date, sip, [open * 25, high * 25, low * 25, close * 25, volume]];
  });
  const refused = await fetchDays('GPUSC', invented, '2022-12-01T00:00:00Z');
  assert.deepEqual(names(refused.candles), sipDays);
  assert.equal(refused.yahooOnlyDays, undefined);

  // SIP invents one instead: Yahoo's prices hold, however far SIP's are from them.
  const falseSip = sessions.map(([date, sip, yahoo]): SessionRow => {
    if (!sip || date === '2023-01-10') return [date, sip, yahoo];
    const [open, high, low, close, volume] = sip;
    return [date, [open * 25, high * 25, low * 25, close * 25, volume], yahoo];
  });
  const trusted = await fetchDays('GPUSD', falseSip, '2022-12-01T00:00:00Z');
  assert.deepEqual(names(trusted.yahooOnlyDays), ['12-29', '12-30', '01-06']);
});

test("Yahoo's own prices refute a split that did not happen", async () => {
  const bar = (price: number, close = price): Ohlcv => [
    price,
    price * 1.1,
    close * 0.9,
    close,
    1e5,
  ];
  const ask = async (
    rows: readonly [date: string, yahoo: Ohlcv][],
    splits: Record<string, [numerator: number, denominator: number]>,
    from: string,
  ) => {
    let verdict: boolean | undefined;
    const sessions = rows.map(([date, yahoo]): SessionRow => [date, null, yahoo]);
    await withProviders({ now: '2026-12-22T21:30:00Z', sessions, splits }, async () => {
      verdict = await hasInventedYahooSplit('BFLR', at(from), 5_000);
    });
    return verdict;
  };
  // BFLR: a hundred times higher up to the day of the split, and the market did not move.
  const bflr: [string, Ohlcv][] = [
    ['2026-12-15', bar(0.4, 0.5)],
    ['2026-12-16', bar(0.5)],
    ['2026-12-17', bar(0.3, 0.5)],
    ['2026-12-18', bar(0.005, 0.004)],
    ['2026-12-21', bar(0.004)],
  ];
  assert.equal(await ask(bflr, { '2026-12-18': [1, 100] }, '2026-12-15'), true);
  // The same prices without that record say nothing, nor does it to the days after it.
  assert.equal(await ask(bflr, {}, '2026-12-15'), false);
  assert.equal(await ask(bflr, { '2026-12-18': [1, 100] }, '2026-12-18'), false);
  // Nor is it borne out on its morning, before the first trade.
  assert.equal(await ask(bflr.slice(0, 3), { '2026-12-18': [1, 100] }, '2026-12-15'), true);
  // A thin stock's last day before it can be one without a trade, at the price of the one before.
  const still: [string, Ohlcv] = ['2026-12-17', [0.5, 0.5, 0.5, 0.5, 0]];
  const thin = [...bflr.slice(0, 2), still, ...bflr.slice(3)];
  assert.equal(await ask(thin, { '2026-12-18': [1, 100] }, '2026-12-17'), true);
  // A real split Yahoo applied, on a day the stock lost a third, and one it is late with.
  const real = bflr.map(([date], index): [string, Ohlcv] => [date, bar(index < 3 ? 6 : 4)]);
  assert.equal(await ask(real, { '2026-12-18': [1, 30] }, '2026-12-15'), false);
  const late = bflr.map(([date], index): [string, Ohlcv] => [date, bar(index < 3 ? 0.2 : 6)]);
  assert.equal(await ask(late, { '2026-12-18': [1, 30] }, '2026-12-15'), false);
  // An older refuted one is in the stored prices already: the real one is what moved the rows.
  const twice = real.map(([date, row], index): [string, Ohlcv] => [date, index ? row : bar(2)]);
  assert.equal(await ask(twice, { '2026-12-16': [3, 1] }, '2026-12-15'), true);
  const both: Record<string, [number, number]> = { '2026-12-18': [1, 30], '2026-12-16': [3, 1] };
  assert.equal(await ask(twice, both, '2026-12-15'), false);
  // A 4:1 split that did not happen.
  const forward = bflr.map(([date], index): [string, Ohlcv] => [date, bar(index < 3 ? 25 : 100)]);
  assert.equal(await ask(forward, { '2026-12-18': [4, 1] }, '2026-12-15'), true);
});

test('no day before a split the market did not make is proven, whoever serves it', async () => {
  const bar = (price: number): Ohlcv => [price, price * 1.01, price * 0.99, price, 1e5];
  const dates = [
    '2026-12-14',
    '2026-12-15',
    '2026-12-16',
    '2026-12-17',
    '2026-12-18',
    '2026-12-21',
  ];
  /** The days left of those before the split, which both providers serve at `before`. */
  const prove = async (before: number, splits: Record<string, [number, number]>, count = 6) => {
    const sessions = dates
      .slice(0, count)
      .map(
        (date): SessionRow => [
          date,
          bar(date < '2026-12-18' ? before : 10),
          bar(date < '2026-12-18' ? before : 10),
        ],
      );
    let proven: string[] | undefined;
    await withProviders({ now: '2026-12-22T21:30:00Z', sessions, splits }, async () => {
      const fetched = await fetchStockCandlesForPersistence(
        'BFLR',
        '1d',
        at('2026-12-14'),
        at('2026-12-17'),
        100,
        5_000,
      );
      const result = await selectProvenDays(
        'BFLR',
        at('2026-12-14'),
        fetched.candles,
        new Set(),
        5_000,
      );
      proven = result!.days.map(({ time }) => new Date(time).toISOString().slice(0, 10));
    });
    return proven;
  };
  const older = dates.slice(0, 4);
  // One the market bears out, and none at all.
  assert.deepEqual(await prove(10, { '2026-12-18': [1, 35] }), older);
  assert.deepEqual(await prove(10, {}), older);
  // Both providers applied a 1:35, a 2:3 that did not happen, and one that has not traded yet.
  assert.deepEqual(await prove(350, { '2026-12-18': [1, 35] }), []);
  assert.deepEqual(await prove(15, { '2026-12-18': [2, 3] }), []);
  assert.deepEqual(await prove(10, { '2026-12-18': [1, 35] }, 4), []);
  // It says nothing about the days after it.
  assert.deepEqual(await prove(10, { '2026-12-16': [1, 35] }), older);
  assert.deepEqual(await prove(10, { '2026-12-16': [35, 1], '2026-12-15': [1, 35] }), older);
});
