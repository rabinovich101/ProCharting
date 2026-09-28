import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  fetchStockCandlesWithProvider,
  rebuildSettledPeriodCandles,
} from '../src/upstream/stocks.ts';
import type { SourcedCandle } from '../src/types.ts';

type Ohlcv = [open: number, high: number, low: number, close: number, volume: number];

const NOW = Date.parse('2026-09-28T18:00:00Z');

const bar = (
  time: string | number,
  [open, high, low, close, volume]: Ohlcv,
  sourceProvider: SourcedCandle['sourceProvider'],
): SourcedCandle => ({
  time: typeof time === 'number' ? time : Date.parse(time),
  open,
  high,
  low,
  close,
  volume,
  sourceProvider,
});

/** SIP daily rows as production stored them, keyed at the 09:30 New York session open. */
const sipDays = (rows: readonly [string, ...Ohlcv][], hour = '13:30'): SourcedCandle[] =>
  rows.map(([date, ...values]) => bar(`${date}T${hour}:00Z`, values, 'alpaca_sip'));

const rebuildOne = (
  period: SourcedCandle,
  dailies: readonly SourcedCandle[],
  interval: '1w' | '1M' = '1w',
): SourcedCandle => {
  // The daily request starts at the period key, as `fetchYahooCandles` sends it.
  const [rebuilt] = rebuildSettledPeriodCandles(
    [period],
    dailies,
    interval,
    period.time,
    dailies[dailies.length - 1]!.time + 7 * 24 * 60 * 60 * 1000,
    NOW,
  );
  return rebuilt!;
};

// Week of 2024-09-02 (Labor Day). Yahoo's 1wk rows as it served them on 2026-09-28 and the SIP
// daily rows production held for the same sessions.
const LABOR_DAY_WEEK = '2024-09-02T04:00:00Z';
const SPY_LABOR_DAY_DAYS = sipDays([
  ['2024-09-03', 560.47, 560.81, 549.51, 552.08, 60_600_113],
  ['2024-09-04', 550.2, 554.43, 549.46, 550.95, 47_224_939],
  ['2024-09-05', 550.89, 553.7995, 547.1, 549.61, 44_264_258],
  ['2024-09-06', 549.94, 551.6, 539.44, 540.36, 68_493_805],
]);

test("a settled week takes its open from the SIP days, not Yahoo's stale previous close", () => {
  // Yahoo opened SPY's Labor Day week at the 2024-08-29 close.
  const yahoo = bar(LABOR_DAY_WEEK, [558.35, 560.81, 539.44, 540.36, 220_583_100], 'yahoo');
  assert.deepEqual(
    rebuildOne(yahoo, SPY_LABOR_DAY_DAYS),
    bar(LABOR_DAY_WEEK, [560.47, 560.81, 539.44, 540.36, 220_583_115], 'alpaca_sip'),
  );
});

test("a split-unadjusted Yahoo open no longer sets the week's high or low", () => {
  // XLE's 90.94 is 2 x its 45.47 close of 2024-08-29, before the later 2-for-1 split.
  const xle = bar(LABOR_DAY_WEEK, [90.94, 90.94, 42.83, 43.005, 129_211_400], 'yahoo');
  assert.deepEqual(
    rebuildOne(
      xle,
      sipDays([
        ['2024-09-03', 44.9, 44.96, 44.22, 44.51, 38_194_160],
        ['2024-09-04', 44.55, 44.84, 43.8, 43.89, 30_113_984],
        ['2024-09-05', 44.21, 44.24, 43.51, 43.55, 24_991_290],
        ['2024-09-06', 43.65, 43.91, 42.83, 43.01, 35_912_028],
      ]),
    ),
    bar(LABOR_DAY_WEEK, [44.9, 44.96, 42.83, 43.01, 129_211_462], 'alpaca_sip'),
  );

  // UVXY's 22.77 is its 113.85 close of 2024-08-29 divided by the later 1-for-5 reverse split.
  const uvxy = bar(LABOR_DAY_WEEK, [22.77, 160.9, 22.77, 151.8, 18_081_680], 'yahoo');
  assert.deepEqual(
    rebuildOne(
      uvxy,
      sipDays([
        ['2024-09-03', 112.5, 147.5, 112.15, 141.5, 4_803_284],
        ['2024-09-04', 147.15, 151.8, 132.3, 146.45, 4_031_901],
        ['2024-09-05', 143.5, 145.9, 132.85, 136.2, 3_560_574],
        ['2024-09-06', 132.55, 160.9, 130.01, 151.8, 5_685_928],
      ]),
    ),
    bar(LABOR_DAY_WEEK, [112.5, 160.9, 112.15, 151.8, 18_081_687], 'alpaca_sip'),
  );
});

test("a settled month is rebuilt from all of its SIP days", () => {
  const month = '2024-09-01T04:00:00Z';
  const yahoo = bar(month, [90.94, 90.94, 41.51, 43.9, 652_417_200], 'yahoo');
  const september = sipDays([
    ['2024-09-03', 44.9, 44.96, 44.22, 44.51, 38_194_160],
    ['2024-09-04', 44.55, 44.84, 43.8, 43.89, 30_113_984],
    ['2024-09-05', 44.21, 44.24, 43.51, 43.55, 24_991_290],
    ['2024-09-06', 43.65, 43.91, 42.83, 43.01, 35_912_028],
    ['2024-09-09', 43.14, 43.72, 43.07, 43.32, 32_824_322],
    ['2024-09-10', 43.38, 43.44, 42.21, 42.57, 49_326_820],
    ['2024-09-11', 42.57, 42.59, 41.51, 42.18, 48_125_724],
    ['2024-09-12', 42.34, 42.72, 42.03, 42.56, 31_769_226],
    ['2024-09-13', 42.77, 43.12, 42.67, 42.8, 26_195_462],
    ['2024-09-16', 43.16, 43.56, 42.96, 43.29, 26_875_438],
    ['2024-09-17', 43.3, 43.9, 43.21, 43.87, 25_034_684],
    ['2024-09-18', 43.81, 44.5, 43.75, 43.96, 28_209_578],
    ['2024-09-19', 44.7, 44.98, 44.24, 44.48, 37_806_716],
    ['2024-09-20', 44.3, 44.49, 43.89, 44.38, 27_961_604],
    ['2024-09-23', 44.1, 44.78, 43.95, 44.56, 26_630_108],
    ['2024-09-24', 45.07, 45.07, 44.39, 44.45, 34_627_308],
    ['2024-09-25', 44.34, 44.47, 43.49, 43.58, 27_633_552],
    ['2024-09-26', 42.72, 43.29, 42.59, 42.73, 46_896_314],
    ['2024-09-27', 42.96, 43.66, 42.93, 43.6, 30_489_512],
    ['2024-09-30', 43.52, 43.98, 43.26, 43.9, 22_809_424],
  ]);
  assert.deepEqual(
    rebuildOne(yahoo, september, '1M'),
    bar(month, [44.9, 45.07, 41.51, 43.9, 652_427_254], 'alpaca_sip'),
  );
});

test("a Yahoo daily bad print no longer sets the week's low", () => {
  // Yahoo's CVX 2021-06-17 daily low is 96.31; SIP has 105.6225 and the week's floor is 102.91.
  const week = '2021-06-14T04:00:00Z';
  const yahoo = bar(week, [108.18, 110.51, 96.31, 103.03, 65_497_700], 'yahoo');
  assert.deepEqual(
    rebuildOne(
      yahoo,
      sipDays([
        ['2021-06-14', 108.18, 108.96, 106.83, 107.97, 9_744_968],
        ['2021-06-15', 108.41, 110.48, 108.39, 110.3, 11_887_599],
        ['2021-06-16', 110.03, 110.51, 108.9, 109.67, 10_681_480],
        ['2021-06-17', 109.24, 109.9836, 105.6225, 107.07, 16_418_262],
        ['2021-06-18', 105.25, 106.27, 102.91, 103.03, 30_449_039],
      ]),
    ),
    bar(week, [108.18, 110.51, 102.91, 103.03, 79_181_348], 'alpaca_sip'),
  );
});

test('a week on a different adjustment basis moves onto its SIP days', () => {
  // AMC's Yahoo history is 1.63 times SIP's, which is adjusted for the 2022 APE distribution.
  const week = '2020-07-27T04:00:00Z';
  const yahoo = bar(week, [40.1, 43.4, 38.1, 40.4, 2_098_050], 'yahoo');
  const rebuilt = rebuildOne(
    yahoo,
    sipDays([
      ['2020-07-27', 24.63, 24.76, 23.41, 23.77, 302_590],
      ['2020-07-28', 23.77, 26.11, 23.59, 25.49, 626_590],
      ['2020-07-29', 24.94, 25.8, 24.27, 25.56, 562_227],
      ['2020-07-30', 25.25, 26.66, 24.94, 25.31, 375_102],
      ['2020-07-31', 25.19, 25.49, 24.27, 24.82, 269_542],
    ]),
  );
  assert.deepEqual(rebuilt, bar(week, [24.63, 26.66, 23.41, 24.82, 2_136_051], 'alpaca_sip'));
});

test('a period the SIP days do not wholly cover keeps its Yahoo bar', () => {
  // July 2020 straddles the SIP start (2020-07-27): its earlier sessions are Yahoo's.
  const july = bar('2020-07-01T04:00:00Z', [42.6, 48.2, 38.1, 40.4, 8_177_990], 'yahoo');
  const lastWeek = sipDays([['2020-07-27', 24.63, 24.76, 23.41, 23.77, 302_590]]);
  assert.deepEqual(
    rebuildSettledPeriodCandles(
      [july],
      lastWeek,
      '1M',
      Date.parse('2020-07-27T13:30:00Z'),
      Date.parse('2020-08-01T00:00:00Z'),
      NOW,
    ),
    [july],
  );

  // A daily response that stops before the period ends cannot rebuild it either, and neither
  // can a truncated one, whose coverage starts at its first row (here the Tuesday after Labor
  // Day, so it cannot show the holiday Monday had no session).
  const yahoo = bar(LABOR_DAY_WEEK, [558.35, 560.81, 539.44, 540.36, 220_583_100], 'yahoo');
  assert.deepEqual(
    rebuildSettledPeriodCandles(
      [yahoo],
      SPY_LABOR_DAY_DAYS.slice(0, 3),
      '1w',
      yahoo.time,
      SPY_LABOR_DAY_DAYS[2]!.time,
      NOW,
    ),
    [yahoo],
  );
  assert.deepEqual(
    rebuildSettledPeriodCandles(
      [yahoo],
      SPY_LABOR_DAY_DAYS,
      '1w',
      SPY_LABOR_DAY_DAYS[0]!.time,
      Date.parse('2024-09-09T00:00:00Z'),
      NOW,
    ),
    [yahoo],
  );
});

test('a period with any Yahoo daily row, or with no daily rows, keeps its Yahoo bar', () => {
  const yahoo = bar(LABOR_DAY_WEEK, [558.35, 560.81, 539.44, 540.36, 220_583_100], 'yahoo');
  const mixed = SPY_LABOR_DAY_DAYS.map((day, index) =>
    index === 2 ? { ...day, sourceProvider: 'yahoo' as const } : day,
  );
  const coverage = [yahoo.time, Date.parse('2024-09-09T00:00:00Z')] as const;
  assert.deepEqual(rebuildSettledPeriodCandles([yahoo], mixed, '1w', ...coverage, NOW), [yahoo]);
  assert.deepEqual(rebuildSettledPeriodCandles([yahoo], [], '1w', ...coverage, NOW), [yahoo]);
});

test('the forming period keeps its Yahoo bar', () => {
  const now = Date.parse('2024-09-05T18:00:00Z');
  const forming = bar(LABOR_DAY_WEEK, [558.35, 560.81, 547.1, 549.61, 152_089_310], 'yahoo');
  assert.deepEqual(
    rebuildSettledPeriodCandles(
      [forming],
      SPY_LABOR_DAY_DAYS.slice(0, 3),
      '1w',
      SPY_LABOR_DAY_DAYS[0]!.time,
      now,
      now,
    ),
    [forming],
  );
});

test('a rebuilt bar is keyed at New York midnight of its first date in both offsets', () => {
  // A thin symbol's Yahoo row can be keyed at its last trade rather than the period open.
  const quoteKeyed = bar('2024-12-04T20:00:00Z', [10, 12, 9, 11, 500], 'yahoo');
  const days = sipDays([
    ['2024-12-02', 10.5, 11, 10, 10.8, 100],
    ['2024-12-04', 10.8, 12.5, 10.6, 12, 200],
  ], '14:30');
  const [week] = rebuildSettledPeriodCandles(
    [quoteKeyed],
    days,
    '1w',
    Date.parse('2024-12-02T05:00:00Z'),
    Date.parse('2024-12-09T00:00:00Z'),
    NOW,
  );
  // Winter: New York midnight is 05:00 UTC.
  assert.deepEqual(week, bar('2024-12-02T05:00:00Z', [10.5, 12.5, 10, 12, 300], 'alpaca_sip'));
});

// ---------------------------------------------------------------------------
// The full 1w request: Yahoo's weekly rows, then SIP daily rows for the settled weeks.

const yahooChart = (
  interval: string,
  rows: readonly [string, ...Ohlcv][],
): Record<string, unknown> => ({
  chart: {
    result: [
      {
        meta: {
          exchangeTimezoneName: 'America/New_York',
          regularMarketTime: NOW / 1000,
          dataGranularity: interval,
        },
        timestamp: rows.map(([time]) => Date.parse(time) / 1000),
        indicators: {
          quote: [
            {
              open: rows.map((row) => row[1]),
              high: rows.map((row) => row[2]),
              low: rows.map((row) => row[3]),
              close: rows.map((row) => row[4]),
              volume: rows.map((row) => row[5]),
            },
          ],
        },
      },
    ],
    error: null,
  },
});

const YAHOO_SPY_WEEKS: [string, ...Ohlcv][] = [
  ['2024-09-02T04:00:00Z', 558.35, 560.81, 539.44, 540.36, 220_583_100],
  ['2024-09-09T04:00:00Z', 544.65, 563.03, 539.96, 562.01, 243_219_100],
];
const SIP_SPY_DAYS: [string, ...Ohlcv][] = [
  ['2024-09-03', 560.47, 560.81, 549.51, 552.08, 60_600_113],
  ['2024-09-04', 550.2, 554.43, 549.46, 550.95, 47_224_939],
  ['2024-09-05', 550.89, 553.7995, 547.1, 549.61, 44_264_258],
  ['2024-09-06', 549.94, 551.6, 539.44, 540.36, 68_493_805],
  ['2024-09-09', 544.65, 547.71, 542.68, 546.41, 40_445_822],
  ['2024-09-10', 548.36, 549.15, 543.38, 548.79, 36_394_579],
  ['2024-09-11', 548.7, 555.36, 539.96, 554.42, 75_248_608],
  ['2024-09-12', 555.01, 559.4, 552.74, 559.09, 51_892_735],
  ['2024-09-13', 559.71, 563.03, 559.45, 562.01, 39_310_501],
];

const withMockedProviders = async (
  options: { alpacaKeys: boolean; alpacaBarsStatus?: number },
  run: (requests: URL[]) => Promise<void>,
): Promise<void> => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  if (options.alpacaKeys) {
    process.env.ALPACA_API_KEY = 'test-key';
    process.env.ALPACA_SECRET_KEY = 'test-secret';
  } else {
    delete process.env.ALPACA_API_KEY;
    delete process.env.ALPACA_SECRET_KEY;
  }
  Date.now = () => NOW;
  const requests: URL[] = [];
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    requests.push(url);
    if (url.hostname === 'api.alpaca.markets') {
      return new Response(
        JSON.stringify(
          SIP_SPY_DAYS.map(([date]) => ({ date, open: '09:30', close: '16:00' })),
        ),
        { status: 200 },
      );
    }
    if (url.hostname === 'data.alpaca.markets') {
      if (options.alpacaBarsStatus !== undefined) {
        return new Response('{"message":"unavailable"}', { status: options.alpacaBarsStatus });
      }
      return new Response(
        JSON.stringify({
          bars: SIP_SPY_DAYS.map(([date, o, h, l, c, v]) => ({
            t: `${date}T04:00:00Z`,
            o,
            h,
            l,
            c,
            v,
          })),
          next_page_token: null,
        }),
        { status: 200 },
      );
    }
    const interval = url.searchParams.get('interval');
    if (interval === '1wk') {
      return new Response(JSON.stringify(yahooChart('1wk', YAHOO_SPY_WEEKS)), { status: 200 });
    }
    // Yahoo's daily rows for the same sessions: the SIP reference and the fallback.
    return new Response(
      JSON.stringify(
        yahooChart(
          '1d',
          SIP_SPY_DAYS.map(([date, ...values]) => [`${date}T13:30:00Z`, ...values]),
        ),
      ),
      { status: 200 },
    );
  }) as typeof fetch;
  try {
    await run(requests);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
};

const WEEKS_START = Date.parse('2024-09-02T04:00:00Z');
const WEEKS_END = Date.parse('2024-09-09T04:00:00Z');

test('a 1w request returns settled weeks rebuilt from verified SIP daily rows', async () => {
  await withMockedProviders({ alpacaKeys: true }, async (requests) => {
    const result = await fetchStockCandlesWithProvider(
      'SPY',
      '1w',
      WEEKS_START,
      WEEKS_END,
      10,
      1_000,
    );
    assert.equal(result.degraded, false);
    assert.deepEqual(result.providers, ['yahoo']);
    assert.deepEqual(result.candles, [
      bar('2024-09-02T04:00:00Z', [560.47, 560.81, 539.44, 540.36, 220_583_115], 'alpaca_sip'),
      bar('2024-09-09T04:00:00Z', [544.65, 563.03, 539.96, 562.01, 243_292_245], 'alpaca_sip'),
    ]);
    const bars = requests.find((url) => url.hostname === 'data.alpaca.markets');
    assert.equal(bars?.searchParams.get('timeframe'), '1Day');
  });
});

test('a 1w request whose SIP leg fails returns Yahoo weeks, degraded', async () => {
  await withMockedProviders({ alpacaKeys: true, alpacaBarsStatus: 403 }, async () => {
    const result = await fetchStockCandlesWithProvider(
      'SPY',
      '1w',
      WEEKS_START,
      WEEKS_END,
      10,
      1_000,
    );
    assert.equal(result.degraded, true);
    assert.deepEqual(
      result.candles,
      YAHOO_SPY_WEEKS.map(([time, ...values]) => bar(time, values, 'yahoo')),
    );
  });
});

test('without Alpaca access a 1w request makes no daily request', async () => {
  await withMockedProviders({ alpacaKeys: false }, async (requests) => {
    const result = await fetchStockCandlesWithProvider(
      'SPY',
      '1w',
      WEEKS_START,
      WEEKS_END,
      10,
      1_000,
    );
    assert.equal(result.degraded, false);
    assert.equal(result.candles[0]!.open, 558.35);
    assert.deepEqual(
      requests.map((url) => url.searchParams.get('interval')),
      ['1wk'],
    );
  });
});
