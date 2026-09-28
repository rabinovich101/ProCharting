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

const SPY = REFUSED['SPY 2026-02-02']!;
const SPY_OPEN = Date.parse(SPY.open);
const SPY_CLOSE = Date.parse('2026-02-02T21:00:00Z');

interface ProviderStub {
  yahooStatus?: number;
  rangeStatus?: number;
}

/** Answers the calendar, SIP 1Day/30Min and Yahoo 1d requests for SPY 2026-02-02. */
const withSpyProviders = async (
  stub: ProviderStub,
  run: (requests: URL[]) => Promise<void>,
): Promise<void> => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  const requests: URL[] = [];
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    requests.push(url);
    if (url.hostname === 'api.alpaca.markets') {
      return new Response(JSON.stringify([{ date: '2026-02-02', open: '09:30', close: '16:00' }]));
    }
    if (url.hostname === 'query2.finance.yahoo.com') {
      if (stub.yahooStatus) return new Response('{}', { status: stub.yahooStatus });
      const [open, high, low, close] = SPY.yahoo;
      return new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                timestamp: [SPY_OPEN / 1000],
                indicators: {
                  quote: [
                    { open: [open], high: [high], low: [low], close: [close], volume: [79286500] },
                  ],
                },
              },
            ],
            error: null,
          },
        }),
      );
    }
    assert.equal(url.hostname, 'data.alpaca.markets');
    if (url.searchParams.get('timeframe') === '30Min') {
      if (stub.rangeStatus) return new Response('{}', { status: stub.rangeStatus });
      assert.equal(url.searchParams.get('start'), new Date(SPY_OPEN).toISOString());
      assert.equal(url.searchParams.get('feed'), 'sip');
      assert.equal(url.searchParams.get('adjustment'), 'split,spin-off');
      return new Response(
        JSON.stringify({
          bars: [
            // Pre-market and post-market bars are outside the session and ignored.
            { t: '2026-02-02T13:00:00Z', o: 688.9, h: 689.69, l: 681.94, c: 688.62, v: 357202 },
            { t: '2026-02-02T14:30:00Z', o: 689.58, h: 693.84, l: 689.425, c: 692.7, v: 11811998 },
            { t: '2026-02-02T17:30:00Z', o: 696.23, h: 696.93, l: 696.05, c: 696.41, v: 2164560 },
            { t: '2026-02-02T20:30:00Z', o: 695.81, h: 695.96, l: 695.08, c: 695.46, v: 13121603 },
            { t: '2026-02-02T21:00:00Z', o: 695.47, h: 695.91, l: 694.94, c: 695.65, v: 6017963 },
          ],
          next_page_token: null,
        }),
      );
    }
    assert.equal(url.searchParams.get('timeframe'), '1Day');
    const [open, high, low, close, volume] = SPY.sip;
    return new Response(
      JSON.stringify({
        bars: [{ t: '2026-02-02T05:00:00Z', o: open, h: high, l: low, c: close, v: volume }],
        next_page_token: null,
      }),
    );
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

test('a settled SIP-only daily fetch refuses the SPY 2026-02-02 bad print', async () => {
  await withSpyProviders({}, async (requests) => {
    const result = await fetchStockCandlesWithProvider(
      'SPY',
      '1d',
      SPY_OPEN,
      SPY_OPEN,
      10,
      1_000,
    );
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
      {
        time: SPY_OPEN,
        side: 'low',
        sip: 69.005,
        yahoo: 689.42,
        intraday: 689.425,
        verdict: 'refuted',
      },
    ]);
    assert.equal(rangeRequests(requests), 1);

    // A settled session is verified once per process.
    const again = await fetchStockCandlesWithProvider('SPY', '1d', SPY_OPEN, SPY_OPEN, 10, 1_000);
    assert.equal(again.candles[0]!.low, 689.425);
    assert.equal(rangeRequests(requests), 1);
  });
});

test('the live daily merge refuses a settled SIP bad print before it replaces Yahoo', async () => {
  const originalNow = Date.now;
  Date.now = () => SPY_CLOSE + ALPACA_SIP_DELAY_MS + 60_000;
  try {
    await withSpyProviders({}, async () => {
      const result = await fetchStockCandlesForPersistence(
        'SPY',
        '1d',
        SPY_OPEN,
        Date.now(),
        10,
        1_000,
      );
      const row = result.candles.find((candle) => candle.time === SPY_OPEN);
      assert.equal(row?.sourceProvider, 'alpaca_sip');
      assert.equal(row?.low, 689.425);
      assert.equal(row?.volume, 79_286_521);
      assert.equal(result.disputes?.[0]?.verdict, 'refuted');
    });
  } finally {
    Date.now = originalNow;
  }
});

test('a failed SIP intraday check withholds the row and degrades the result', async () => {
  const originalFetch = globalThis.fetch;
  await withSpyProviders({ rangeStatus: 503 }, async () => {
    const stubbed = globalThis.fetch;
    // A distinct close (the cache's price basis) keeps this out of the per-process verdict cache.
    globalThis.fetch = (async (input) => {
      const url = new URL(String(input));
      if (url.searchParams.get('timeframe') === '1Day') {
        return new Response(
          JSON.stringify({
            bars: [
              { t: '2026-02-02T05:00:00Z', o: 689.58, h: 696.93, l: 69.004, c: 695.42, v: 1 },
            ],
            next_page_token: null,
          }),
        );
      }
      return stubbed(input);
    }) as typeof fetch;
    const result = await fetchStockCandlesWithProvider('SPY', '1d', SPY_OPEN, SPY_OPEN, 10, 5_000);
    // Absent, not unchecked: a stored row that an earlier check repaired stays as it is.
    assert.deepEqual(result.candles, []);
    assert.equal(result.degraded, true);
    assert.equal(result.disputes?.[0]?.verdict, 'withheld');
  });
  assert.equal(globalThis.fetch, originalFetch);
});

test('a failed Yahoo reference never returns settled SIP daily rows unchecked', async () => {
  await withSpyProviders({ yahooStatus: 503 }, async (requests) => {
    // The settled leg fails over to Yahoo, which is down too.
    await assert.rejects(
      fetchStockCandlesWithProvider('SPY', '1d', SPY_OPEN, SPY_OPEN, 10, 5_000),
      /Yahoo Finance returned no chart data/,
    );
    assert.equal(rangeRequests(requests), 0);
  });
  const originalNow = Date.now;
  Date.now = () => SPY_CLOSE + ALPACA_SIP_DELAY_MS + 60_000;
  try {
    await withSpyProviders({ yahooStatus: 503 }, async () => {
      await assert.rejects(
        fetchStockCandlesForPersistence('SPY', '1d', SPY_OPEN, Date.now(), 10, 5_000),
        /Yahoo Finance returned no chart data/,
      );
    });
  } finally {
    Date.now = originalNow;
  }
});
