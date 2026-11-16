import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ALPACA_SIP_DELAY_MS,
  fetchStockCandlesForPersistence,
  fetchStockCandlesWithProvider,
  findSipDailyExtremeClaims,
  resolveSipDailyExtremeClaims,
  type SessionPriceRange,
} from '../src/upstream/stocks.ts';
import type { Candle } from '../src/types.ts';

interface SessionFixture {
  open: string;
  sip: [open: number, high: number, low: number, close: number, volume: number];
  yahoo: [open: number, high: number, low: number, close: number];
  /** SIP's regular-session 30-minute low and high. */
  range: [low: number, high: number] | null;
}

// Values observed from Alpaca (`feed=sip`, `adjustment=split,spin-off`) and Yahoo on 2026-09-28.
const REFUSED: Record<string, SessionFixture & { side: 'low' | 'high'; repaired: number }> = {
  'SPY 2026-02-02': {
    open: '2026-02-02T14:30:00Z',
    sip: [689.58, 696.93, 69.005, 695.41, 79_286_521],
    yahoo: [689.58, 696.93, 689.42, 695.41],
    range: [689.425, 696.93],
    side: 'low',
    repaired: 689.425,
  },
  'IVW 2023-11-09': {
    open: '2023-11-09T14:30:00Z',
    sip: [70.29, 70.31, 7.05, 69.5, 1_470_215],
    yahoo: [70.29, 70.31, 69.45, 69.5],
    range: [69.45, 70.31],
    side: 'low',
    repaired: 69.45,
  },
  'MRK 2021-06-11': {
    open: '2021-06-11T13:30:00Z',
    sip: [76.71, 76.86, 15.32, 76.27, 23_794_463],
    yahoo: [76.71, 76.86, 75.61, 76.27],
    range: [75.6, 76.86],
    side: 'low',
    repaired: 75.6,
  },
  'VZ 2026-01-08': {
    open: '2026-01-08T14:30:00Z',
    sip: [40.17, 40.73, 10.5999, 40.57, 28_103_001],
    yahoo: [40.17, 40.73, 40.06, 40.57],
    range: [40.0645, 40.73],
    side: 'low',
    repaired: 40.0645,
  },
  'NVDA 2024-06-10': {
    open: '2024-06-10T13:30:00Z',
    sip: [120.37, 195.95, 117.01, 121.79, 314_162_666],
    yahoo: [120.37, 123.1, 117.01, 121.79],
    range: [117.01, 123.1],
    side: 'high',
    repaired: 123.1,
  },
  'TSLA 2021-03-01': {
    open: '2021-03-01T14:30:00Z',
    sip: [230.04, 290.67, 228.35, 239.48, 84_058_389],
    yahoo: [230.0367, 239.6667, 228.35, 239.4767],
    range: [228.35, 239.67],
    side: 'high',
    repaired: 239.67,
  },
  'TSLA 2021-03-04': {
    open: '2021-03-04T14:30:00Z',
    sip: [218.6, 291.31, 200, 207.15, 200_166_678],
    yahoo: [218.6, 222.8167, 200, 207.1467],
    range: [200, 222.82],
    side: 'high',
    repaired: 222.82,
  },
  'UBS 2022-08-30': {
    open: '2022-08-30T13:30:00Z',
    sip: [16.12, 16.14, 0.9242, 15.95, 2_334_922],
    yahoo: [16.12, 16.14, 15.924, 15.95],
    range: [15.8638, 16.14],
    side: 'low',
    repaired: 15.8638,
  },
  'KODK 2020-07-28': {
    open: '2020-07-28T13:30:00Z',
    sip: [9.63, 11.8, 6, 7.94, 284_797_174],
    yahoo: [9.63, 11.8, 7.62, 7.94],
    range: [7.62, 11.8],
    side: 'low',
    repaired: 7.62,
  },
};

// Real prints the 30-minute bars leave out (Yahoo reports them too) and genuinely wild sessions.
const UNDISPUTED: Record<string, SessionFixture> = {
  'NFLX 2025-01-21': {
    open: '2025-01-21T14:30:00Z',
    sip: [86.35, 91.64, 85.47, 86.97, 98_513_510],
    yahoo: [86.353, 91.64, 85.475, 86.968],
    range: [85.47, 87.35],
  },
  'ICLN 2025-08-18': {
    open: '2025-08-18T13:30:00Z',
    sip: [14.295, 15.22, 14.295, 14.49, 5_585_670],
    yahoo: [14.3, 15.22, 14.3, 14.49],
    range: [14.295, 14.53],
  },
  'CBOE 2025-07-11': {
    open: '2025-07-11T13:30:00Z',
    sip: [233.53, 236.78, 231.81, 235.01, 669_308],
    yahoo: [233.53, 236.78, 231.81, 235.01],
    range: [231.81, 236.24],
  },
  'WOK 2026-05-11': {
    open: '2026-05-11T13:30:00Z',
    sip: [158, 409, 19.2, 392, 1_524_163],
    yahoo: [158, 409, 19.2, 392],
    range: [19.2, 409],
  },
  // Yahoo sits on a price basis 150 times lower after later reverse splits; the closes carry it.
  'CTNT 2024-05-20': {
    open: '2024-05-20T13:30:00Z',
    sip: [5_097_600, 7_084_800, 1_300_800, 7_084_800, 31],
    yahoo: [33_984, 47_232, 8_672, 47_232],
    range: [1_300_800, 7_041_600],
  },
};

// Yahoo disagrees, but SIP's own intraday bars carry the extreme: not provable, so kept.
const CONFIRMED: Record<string, SessionFixture> = {
  'SNDL 2021-02-11': {
    open: '2021-02-11T14:30:00Z',
    sip: [39.6, 39.6, 10, 23.8, 297_981_569],
    yahoo: [39.6, 39.6, 21.5, 23.8],
    range: [10, 39.6],
  },
  'T 2023-01-24': {
    open: '2023-01-24T14:30:00Z',
    sip: [18.97, 22.84, 15.15, 19.16, 32_858_473],
    yahoo: [18.97, 21.53, 18.7, 19.16],
    range: [15.15, 22.72],
  },
};

const sipCandle = (fixture: SessionFixture): Candle => ({
  time: Date.parse(fixture.open),
  open: fixture.sip[0],
  high: fixture.sip[1],
  low: fixture.sip[2],
  close: fixture.sip[3],
  volume: fixture.sip[4],
});

const yahooCandle = (fixture: SessionFixture): Candle => ({
  time: Date.parse(fixture.open),
  open: fixture.yahoo[0],
  high: fixture.yahoo[1],
  low: fixture.yahoo[2],
  close: fixture.yahoo[3],
  volume: 0,
});

const sessionRanges = (fixture: SessionFixture): Map<number, SessionPriceRange | null> =>
  new Map([
    [
      Date.parse(fixture.open),
      fixture.range && { low: fixture.range[0], high: fixture.range[1] },
    ],
  ]);

for (const [name, fixture] of Object.entries(REFUSED)) {
  test(`${name}: an extreme neither Yahoo nor SIP intraday reaches is clamped`, () => {
    const candle = sipCandle(fixture);
    const claims = findSipDailyExtremeClaims([candle], [yahooCandle(fixture)]);
    assert.deepEqual(
      claims.map((claim) => claim.side),
      [fixture.side],
    );
    const resolved = resolveSipDailyExtremeClaims([candle], claims, sessionRanges(fixture));
    assert.equal(resolved.disputes[0]!.verdict, 'refuted');
    assert.equal(resolved.candles[0]![fixture.side], fixture.repaired);
    // Everything else is the SIP row as sent: open, close, volume and the other extreme.
    const { [fixture.side]: _repaired, ...rest } = resolved.candles[0]!;
    const { [fixture.side]: _original, ...expected } = candle;
    assert.deepEqual(rest, expected);
    // The input row is not mutated.
    assert.equal(candle[fixture.side], fixture.side === 'low' ? fixture.sip[2] : fixture.sip[1]);
  });
}

for (const [name, fixture] of Object.entries(UNDISPUTED)) {
  test(`${name}: an extreme Yahoo also reports is not questioned`, () => {
    assert.deepEqual(findSipDailyExtremeClaims([sipCandle(fixture)], [yahooCandle(fixture)]), []);
  });
}

for (const [name, fixture] of Object.entries(CONFIRMED)) {
  test(`${name}: an extreme SIP intraday bars carry is kept and reported`, () => {
    const candle = sipCandle(fixture);
    const claims = findSipDailyExtremeClaims([candle], [yahooCandle(fixture)]);
    assert.ok(claims.length > 0);
    const resolved = resolveSipDailyExtremeClaims([candle], claims, sessionRanges(fixture));
    assert.deepEqual(
      resolved.disputes.map((dispute) => dispute.verdict),
      claims.map(() => 'confirmed'),
    );
    assert.deepEqual(resolved.candles, [candle]);
  });
}

test('a disputed extreme without SIP intraday bars is kept as unverifiable', () => {
  const fixture = { ...REFUSED['SPY 2026-02-02']!, range: null };
  const candle = sipCandle(fixture);
  const claims = findSipDailyExtremeClaims([candle], [yahooCandle(fixture)]);
  const resolved = resolveSipDailyExtremeClaims([candle], claims, sessionRanges(fixture));
  assert.equal(resolved.disputes[0]!.verdict, 'unverifiable');
  assert.deepEqual(resolved.candles, [candle]);
  assert.equal(resolved.withheld.size, 0);
});

test('a disputed session that was not checked is withheld', () => {
  const fixture = REFUSED['SPY 2026-02-02']!;
  const candle = sipCandle(fixture);
  const claims = findSipDailyExtremeClaims([candle], [yahooCandle(fixture)]);
  const resolved = resolveSipDailyExtremeClaims([candle], claims, new Map());
  assert.equal(resolved.disputes[0]!.verdict, 'withheld');
  assert.deepEqual(resolved.candles, []);
  assert.deepEqual([...resolved.withheld], [candle.time]);
});

test('a session Yahoo does not hold cannot be disputed', () => {
  const fixture = REFUSED['SPY 2026-02-02']!;
  assert.deepEqual(findSipDailyExtremeClaims([sipCandle(fixture)], []), []);
});

test('the reach includes the opening and closing prints', () => {
  // A low printed by the closing cross, below every 30-minute bar, is a real print.
  const candle: Candle = {
    time: Date.parse('2026-02-02T14:30:00Z'),
    open: 100,
    high: 101,
    low: 90,
    close: 90,
    volume: 1,
  };
  const claims = [
    { time: candle.time, side: 'low' as const, sip: 90, yahoo: 95 },
  ];
  const resolved = resolveSipDailyExtremeClaims(
    [candle],
    claims,
    new Map([[candle.time, { low: 95, high: 101 }]]),
  );
  assert.equal(resolved.disputes[0]!.verdict, 'confirmed');
  assert.equal(resolved.candles[0]!.low, 90);
});

interface ProviderScenario {
  symbol: string;
  /** New York calendar date of the session. */
  date: string;
  sessionOpen: string;
  sessionClose: string;
  sip: [open: number, high: number, low: number, close: number, volume: number];
  /** Yahoo daily rows as [session open ISO, open, high, low, close]. */
  yahoo: [string, number, number, number, number][];
  /** SIP 30-minute bars as [time ISO, low, high]. */
  bars30: [string, number, number][];
  yahooStatus?: number;
  yahooNoData?: boolean;
  /** Yahoo's `meta.firstTradeDate`, epoch seconds. */
  yahooFirstTradeDate?: number;
  /** 'hang' never answers until the request is aborted. */
  rangeResponse?: number | 'hang' | 'empty';
}

/** Answers the calendar, SIP 1Day/30Min and Yahoo 1d requests of one scenario. */
const withProviders = async (
  scenario: ProviderScenario,
  run: (requests: URL[]) => Promise<void>,
): Promise<void> => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  const requests: URL[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input));
    requests.push(url);
    if (url.hostname === 'api.alpaca.markets') {
      const open = new Date(scenario.sessionOpen).toLocaleTimeString('en-GB', {
        timeZone: 'America/New_York',
        hour12: false,
      });
      const close = new Date(scenario.sessionClose).toLocaleTimeString('en-GB', {
        timeZone: 'America/New_York',
        hour12: false,
      });
      return json([{ date: scenario.date, open: open.slice(0, 5), close: close.slice(0, 5) }]);
    }
    if (url.hostname === 'query2.finance.yahoo.com') {
      if (scenario.yahooStatus) return json({}, scenario.yahooStatus);
      if (scenario.yahooNoData) {
        return json(
          {
            chart: {
              result: null,
              error: { code: 'Not Found', description: 'No data found, symbol may be delisted' },
            },
          },
          404,
        );
      }
      const rows = scenario.yahoo;
      return json({
        chart: {
          result: [
            {
              ...(scenario.yahooFirstTradeDate === undefined
                ? {}
                : { meta: { firstTradeDate: scenario.yahooFirstTradeDate } }),
              timestamp: rows.map(([time]) => Date.parse(time) / 1000),
              indicators: {
                quote: [
                  {
                    open: rows.map((row) => row[1]),
                    high: rows.map((row) => row[2]),
                    low: rows.map((row) => row[3]),
                    close: rows.map((row) => row[4]),
                    volume: rows.map(() => 1_000),
                  },
                ],
              },
            },
          ],
          error: null,
        },
      });
    }
    assert.equal(url.hostname, 'data.alpaca.markets');
    assert.equal(url.searchParams.get('feed'), 'sip');
    assert.equal(url.searchParams.get('adjustment'), 'split,spin-off');
    if (url.searchParams.get('timeframe') === '30Min') {
      assert.equal(url.searchParams.get('start'), new Date(scenario.sessionOpen).toISOString());
      const response = scenario.rangeResponse;
      if (response === 'hang') {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        });
      }
      if (typeof response === 'number') return json({}, response);
      return json({
        bars:
          response === 'empty'
            ? []
            : scenario.bars30.map(([time, low, high]) => ({
                t: time,
                o: low,
                h: high,
                l: low,
                c: high,
                v: 1,
              })),
        next_page_token: null,
      });
    }
    assert.equal(url.searchParams.get('timeframe'), '1Day');
    const [open, high, low, close, volume] = scenario.sip;
    return json({
      bars: [{ t: `${scenario.date}T05:00:00Z`, o: open, h: high, l: low, c: close, v: volume }],
      next_page_token: null,
    });
  }) as typeof fetch;
  try {
    await run(requests);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
};

const rangeRequests = (requests: readonly URL[]): number =>
  requests.filter((url) => url.searchParams.get('timeframe') === '30Min').length;
const yahooRequests = (requests: readonly URL[]): number =>
  requests.filter((url) => url.hostname === 'query2.finance.yahoo.com').length;

/**
 * SPY 2026-02-02 as the providers served it. Every test gets its own SIP close: the verdict
 * cache is keyed by it, so no test can lean on a verdict an earlier one fetched.
 */
const spy = (close: number, overrides: Partial<ProviderScenario> = {}): ProviderScenario => ({
  symbol: 'SPY',
  date: '2026-02-02',
  sessionOpen: '2026-02-02T14:30:00Z',
  sessionClose: '2026-02-02T21:00:00Z',
  sip: [689.58, 696.93, 69.005, close, 79_286_521],
  yahoo: [['2026-02-02T14:30:00Z', 689.58, 696.93, 689.42, close]],
  bars30: [
    // Pre-market and post-market bars are outside the session and ignored.
    ['2026-02-02T13:00:00Z', 681.94, 689.69],
    ['2026-02-02T14:30:00Z', 689.425, 693.84],
    ['2026-02-02T17:30:00Z', 696.05, 696.93],
    ['2026-02-02T21:00:00Z', 694.94, 695.91],
  ],
  ...overrides,
});
const SPY_OPEN = Date.parse('2026-02-02T14:30:00Z');
const SPY_CLOSE = Date.parse('2026-02-02T21:00:00Z');
const AFTER_SETTLEMENT = SPY_CLOSE + ALPACA_SIP_DELAY_MS + 60_000;

const withClock = async (now: number, run: () => Promise<void>): Promise<void> => {
  const originalNow = Date.now;
  Date.now = () => now;
  try {
    await run();
  } finally {
    Date.now = originalNow;
  }
};

test('a settled SIP-only daily fetch refuses the SPY 2026-02-02 bad print', async () => {
  await withProviders(spy(695.41), async (requests) => {
    const result = await fetchStockCandlesWithProvider('SPY', '1d', SPY_OPEN, SPY_OPEN, 10, 1_000);
    assert.deepEqual(result.candles, [
      {
        time: SPY_OPEN,
        open: 689.58,
        high: 696.93,
        low: 689.425,
        close: 695.41,
        volume: 79_286_521,
        sourceProvider: 'alpaca_sip',
      },
    ]);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.providers, ['alpaca']);
    assert.deepEqual(result.disputes, [
      { time: SPY_OPEN, side: 'low', sip: 69.005, yahoo: 689.42, intraday: 689.425, verdict: 'refuted' },
    ]);
    assert.equal(rangeRequests(requests), 1);
    assert.equal(yahooRequests(requests), 1);

    // A settled session is verified once per process.
    const again = await fetchStockCandlesWithProvider('SPY', '1d', SPY_OPEN, SPY_OPEN, 10, 1_000);
    assert.equal(again.candles[0]!.low, 689.425);
    assert.equal(rangeRequests(requests), 1);
  });
});

test('the live daily merge refuses a settled SIP bad print before it replaces Yahoo', async () => {
  await withClock(AFTER_SETTLEMENT, () =>
    withProviders(spy(695.43), async (requests) => {
      const result = await fetchStockCandlesForPersistence('SPY', '1d', SPY_OPEN, Date.now(), 10, 1_000);
      const row = result.candles.find((candle) => candle.time === SPY_OPEN);
      assert.equal(row?.sourceProvider, 'alpaca_sip');
      assert.equal(row?.low, 689.425);
      assert.equal(row?.volume, 79_286_521);
      assert.equal(result.disputes?.[0]?.verdict, 'refuted');
      assert.equal(rangeRequests(requests), 1);
    }),
  );
});

test('a failed SIP intraday check serves Yahoo for that session in the live merge', async () => {
  await withClock(AFTER_SETTLEMENT, () =>
    withProviders(spy(695.44, { rangeResponse: 503 }), async () => {
      const result = await fetchStockCandlesForPersistence('SPY', '1d', SPY_OPEN, Date.now(), 10, 5_000);
      const row = result.candles.find((candle) => candle.time === SPY_OPEN);
      assert.equal(row?.sourceProvider, 'yahoo');
      assert.equal(row?.low, 689.42);
      assert.equal(result.degraded, true);
      assert.equal(result.disputes?.[0]?.verdict, 'withheld');
    }),
  );
});

test('a failed SIP intraday check serves Yahoo for that session in a settled fetch', async () => {
  await withProviders(spy(695.45, { rangeResponse: 503 }), async () => {
    const result = await fetchStockCandlesWithProvider('SPY', '1d', SPY_OPEN, SPY_OPEN, 10, 5_000);
    // Present, so backfill cannot move past a hole; Yahoo's rank never replaces a stored SIP row.
    assert.equal(result.candles.length, 1);
    assert.equal(result.candles[0]!.sourceProvider, 'yahoo');
    assert.equal(result.candles[0]!.low, 689.42);
    assert.deepEqual(result.providers, ['yahoo', 'alpaca']);
    assert.equal(result.degraded, true);
    assert.equal(result.disputes?.[0]?.verdict, 'withheld');
  });
});

test('a live deadline during the SIP intraday check keeps Yahoo, forming bar included', async () => {
  await withClock(AFTER_SETTLEMENT, () =>
    withProviders(spy(695.46, { rangeResponse: 'hang' }), async () => {
      // gapfill's live deadline; a plain timer, because AbortSignal.timeout does not hold the
      // event loop open while the only pending work is the hanging request.
      const deadline = new AbortController();
      const timer = setTimeout(
        () => deadline.abort(new DOMException('live deadline', 'TimeoutError')),
        300,
      );
      const result = await fetchStockCandlesForPersistence(
        'SPY',
        '1d',
        SPY_OPEN,
        Date.now(),
        10,
        5_000,
        deadline.signal,
      ).finally(() => clearTimeout(timer));
      assert.deepEqual(result.providers, ['yahoo']);
      assert.equal(result.degraded, true);
      assert.equal(result.candles.find((candle) => candle.time === SPY_OPEN)?.low, 689.42);
    }),
  );
});

test('an empty SIP intraday answer keeps the row unverified and is asked again later', async () => {
  const asked = Date.parse('2026-09-28T15:00:00Z');
  await withClock(asked, () =>
    withProviders(spy(695.47, { rangeResponse: 'empty' }), async (requests) => {
      const empty = await fetchStockCandlesWithProvider('SPY', '1d', SPY_OPEN, SPY_OPEN, 10, 1_000);
      assert.equal(empty.candles[0]!.low, 69.005);
      assert.equal(empty.disputes?.[0]?.verdict, 'unverifiable');
      assert.equal(empty.degraded, false);
      // Not on every poll: the empty answer holds for ten minutes.
      await fetchStockCandlesWithProvider('SPY', '1d', SPY_OPEN, SPY_OPEN, 10, 1_000);
      assert.equal(rangeRequests(requests), 1);
    }),
  );
  await withClock(asked + 10 * 60 * 1000 + 1, () =>
    withProviders(spy(695.47), async (requests) => {
      const later = await fetchStockCandlesWithProvider('SPY', '1d', SPY_OPEN, SPY_OPEN, 10, 1_000);
      assert.equal(later.candles[0]!.low, 689.425);
      assert.equal(rangeRequests(requests), 1);
    }),
  );
});

test('a failed Yahoo reference serves the settled SIP rows unchecked, asking Yahoo once', async () => {
  await withProviders(spy(695.48, { yahooStatus: 503 }), async (requests) => {
    const result = await fetchStockCandlesWithProvider('SPY', '1d', SPY_OPEN, SPY_OPEN, 10, 5_000);
    // The upsert keeps a row an earlier check clamped (db.ts `unclampedSipDaily`).
    assert.equal(result.candles[0]!.low, 69.005);
    assert.equal(result.candles[0]!.sourceProvider, 'alpaca_sip');
    assert.equal(result.degraded, true);
    assert.equal(rangeRequests(requests), 0);
    assert.equal(yahooRequests(requests), 3, 'one request, three attempts');
  });
  await withClock(AFTER_SETTLEMENT, () =>
    withProviders(spy(695.48, { yahooStatus: 503 }), async () => {
      const result = await fetchStockCandlesForPersistence('SPY', '1d', SPY_OPEN, Date.now(), 10, 5_000);
      assert.equal(result.candles.find((candle) => candle.time === SPY_OPEN)?.low, 69.005);
      assert.equal(result.degraded, true);
    }),
  );
});

test("Yahoo's first trade date survives every SIP daily path that keeps Yahoo as the reference", async () => {
  const firstTradeDate = 728_317_800; // SPY: 1993-01-29 14:30Z
  // A settled window whose SIP rows all passed the check: Yahoo supplies no row.
  await withProviders(spy(695.51, { yahooFirstTradeDate: firstTradeDate }), async () => {
    const result = await fetchStockCandlesWithProvider('SPY', '1d', SPY_OPEN, SPY_OPEN, 10, 1_000);
    assert.deepEqual(result.providers, ['alpaca']);
    assert.equal(result.firstTradeTime, firstTradeDate * 1000);
  });
  // A session whose check failed keeps Yahoo's row beside the SIP rows.
  await withProviders(
    spy(695.52, { rangeResponse: 503, yahooFirstTradeDate: firstTradeDate }),
    async () => {
      const result = await fetchStockCandlesWithProvider('SPY', '1d', SPY_OPEN, SPY_OPEN, 10, 5_000);
      assert.deepEqual(result.providers, ['yahoo', 'alpaca']);
      assert.equal(result.firstTradeTime, firstTradeDate * 1000);
    },
  );
  // The live merge, which the nightly sweep and the data-quality tail audit take.
  await withClock(AFTER_SETTLEMENT, () =>
    withProviders(spy(695.53, { yahooFirstTradeDate: firstTradeDate }), async () => {
      const result = await fetchStockCandlesForPersistence('SPY', '1d', SPY_OPEN, Date.now(), 10, 1_000);
      assert.deepEqual(result.providers, ['yahoo', 'alpaca']);
      assert.equal(result.firstTradeTime, firstTradeDate * 1000);
    }),
  );
});

test('a Yahoo answer without the session raises no claim', async () => {
  await withProviders(spy(695.49, { yahooNoData: true }), async (requests) => {
    const result = await fetchStockCandlesWithProvider('SPY', '1d', SPY_OPEN, SPY_OPEN, 10, 1_000);
    assert.equal(result.candles[0]!.low, 69.005);
    assert.deepEqual(result.disputes, []);
    assert.equal(rangeRequests(requests), 0);
  });
});

test('a first daily request across the Alpaca floor refuses KODK 2020-07-28 inside the Yahoo prefix merge', async () => {
  const kodk = REFUSED['KODK 2020-07-28']!;
  await withProviders(
    {
      symbol: 'KODK',
      date: '2020-07-28',
      sessionOpen: '2020-07-28T13:30:00Z',
      sessionClose: '2020-07-28T20:00:00Z',
      sip: kodk.sip,
      yahoo: [
        // The credential-free prefix before the Alpaca floor, then the disputed session.
        ['2020-07-24T13:30:00Z', 2.1, 2.2, 2.05, 2.13],
        ['2020-07-28T13:30:00Z', ...kodk.yahoo],
      ],
      bars30: [['2020-07-28T13:30:00Z', 7.62, 11.8]],
    },
    async (requests) => {
      const result = await fetchStockCandlesWithProvider(
        'KODK',
        '1d',
        Date.parse('2020-07-24T00:00:00Z'),
        Date.parse('2020-07-28T13:30:00Z'),
        10,
        1_000,
      );
      assert.deepEqual(
        result.candles.map((candle) => [
          new Date(candle.time).toISOString(),
          candle.sourceProvider,
          candle.low,
        ]),
        [
          ['2020-07-24T13:30:00.000Z', 'yahoo', 2.05],
          ['2020-07-28T13:30:00.000Z', 'alpaca_sip', 7.62],
        ],
      );
      assert.equal(result.disputes?.[0]?.verdict, 'refuted');
      assert.equal(yahooRequests(requests), 1);
    },
  );
});

test('a daily window across the Alpaca floor is covered from its start when Yahoo has nothing before it', async () => {
  // USX on 2026-11-15: SIP serves the sessions from 2020-07-27, Yahoo answers the whole window with
  // no data. Its empty answer covers the prefix, so the history walk can pass the window.
  const start = Date.parse('2020-07-01T00:00:00Z');
  const end = Date.parse('2020-07-28T13:30:00Z');
  await withProviders(
    {
      symbol: 'USX',
      date: '2020-07-28',
      sessionOpen: '2020-07-28T13:30:00Z',
      sessionClose: '2020-07-28T20:00:00Z',
      sip: [4.04, 4.1, 4, 4.05, 120_000],
      yahoo: [],
      yahooNoData: true,
      bars30: [],
    },
    async () => {
      const result = await fetchStockCandlesWithProvider('USX', '1d', start, end, 10_000, 1_000);
      assert.deepEqual(
        result.candles.map((candle) => [new Date(candle.time).toISOString(), candle.sourceProvider]),
        [['2020-07-28T13:30:00.000Z', 'alpaca_sip']],
      );
      assert.equal(result.coverageStart, start);
      assert.equal(result.coverageEnd, end);
      assert.deepEqual(result.providers, ['yahoo', 'alpaca']);
      assert.equal(result.degraded, false);
    },
  );
});
