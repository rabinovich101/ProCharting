import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  fetchStockCandlesWithProvider,
  rebuildSettledPeriodCandles,
  type SipDailyExtremeDispute,
} from '../src/upstream/stocks.ts';
import type { SourcedCandle } from '../src/types.ts';

type Ohlcv = [open: number, high: number, low: number, close: number, volume: number];
type DailyResponse = Parameters<typeof rebuildSettledPeriodCandles>[2];

const NOW = Date.parse('2026-09-28T18:00:00Z');
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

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

/** A settled SIP daily response. Yahoo's reference holds the same sessions unless given. */
const daily = (
  candles: readonly SourcedCandle[],
  coverageStart: number,
  coverageEnd: number,
  extra: Partial<DailyResponse> = {},
): DailyResponse => ({
  candles: [...candles],
  coverageStart,
  coverageEnd,
  referenceCandles: candles.map((day) => ({ ...day, sourceProvider: 'yahoo' as const })),
  ...extra,
});

const rebuildOne = (
  period: SourcedCandle,
  days: readonly SourcedCandle[],
  interval: '1w' | '1M' = '1w',
): SourcedCandle => {
  // The daily request starts at the period key, as `fetchYahooCandles` sends it.
  const [rebuilt] = rebuildSettledPeriodCandles(
    [period],
    interval,
    daily(days, period.time, days[days.length - 1]!.time + WEEK_MS),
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
const SPY_LABOR_DAY_YAHOO = bar(LABOR_DAY_WEEK, [558.35, 560.81, 539.44, 540.36, 220_583_100], 'yahoo');
const LABOR_DAY_WEEK_END = Date.parse('2024-09-09T00:00:00Z');

test("a settled week takes its open from the SIP days, not Yahoo's stale previous close", () => {
  // Yahoo opened SPY's Labor Day week at the 2024-08-29 close.
  assert.deepEqual(
    rebuildOne(SPY_LABOR_DAY_YAHOO, SPY_LABOR_DAY_DAYS),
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

test('a settled month is rebuilt from all of its SIP days', () => {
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
      '1M',
      daily(lastWeek, Date.parse('2020-07-27T13:30:00Z'), Date.parse('2020-08-01T00:00:00Z')),
      NOW,
    ),
    [july],
  );

  // A daily response that stops before the period ends cannot rebuild it either, and neither
  // can a truncated one, whose coverage starts at its first row (here the Tuesday after Labor
  // Day, so it cannot show the holiday Monday had no session).
  const yahoo = SPY_LABOR_DAY_YAHOO;
  assert.deepEqual(
    rebuildSettledPeriodCandles(
      [yahoo],
      '1w',
      daily(SPY_LABOR_DAY_DAYS.slice(0, 3), yahoo.time, SPY_LABOR_DAY_DAYS[2]!.time),
      NOW,
    ),
    [yahoo],
  );
  assert.deepEqual(
    rebuildSettledPeriodCandles(
      [yahoo],
      '1w',
      daily(SPY_LABOR_DAY_DAYS, SPY_LABOR_DAY_DAYS[0]!.time, LABOR_DAY_WEEK_END),
      NOW,
    ),
    [yahoo],
  );
});

test('a period with any Yahoo daily row, or with no daily rows, keeps its Yahoo bar', () => {
  const yahoo = SPY_LABOR_DAY_YAHOO;
  const mixed = SPY_LABOR_DAY_DAYS.map((day, index) =>
    index === 2 ? { ...day, sourceProvider: 'yahoo' as const } : day,
  );
  assert.deepEqual(
    rebuildSettledPeriodCandles([yahoo], '1w', daily(mixed, yahoo.time, LABOR_DAY_WEEK_END), NOW),
    [yahoo],
  );
  assert.deepEqual(
    rebuildSettledPeriodCandles([yahoo], '1w', daily([], yahoo.time, LABOR_DAY_WEEK_END), NOW),
    [yahoo],
  );
});

test("a period with a session SIP has no bar for keeps its Yahoo bar", () => {
  // SUMAU, week of 2026-06-29: only 06-30 traded. Yahoo publishes the other sessions as flat
  // zero-volume rows, so if SIP has no bar for them the lake's 1D keeps Yahoo's rows and a week
  // built from 06-30 alone would sit above the 06-29 daily low.
  const week = '2026-06-29T04:00:00Z';
  const yahoo = bar(week, [10.09, 10.21, 10.09, 10.1, 600], 'yahoo');
  const traded = sipDays([['2026-06-30', 10.21, 10.21, 10.1, 10.1, 600]]);
  const yahooDays = sipDays([
    ['2026-06-29', 10.09, 10.09, 10.09, 10.09, 0],
    ['2026-06-30', 10.21, 10.21, 10.1, 10.1, 600],
    ['2026-07-01', 10.1, 10.1, 10.1, 10.1, 0],
    ['2026-07-02', 10.1, 10.1, 10.1, 10.1, 0],
  ]).map((day) => ({ ...day, sourceProvider: 'yahoo' as const }));
  const end = Date.parse('2026-07-06T00:00:00Z');
  assert.deepEqual(
    rebuildSettledPeriodCandles(
      [yahoo],
      '1w',
      daily(traded, yahoo.time, end, { referenceCandles: yahooDays }),
      NOW,
    ),
    [yahoo],
  );

  // SIP bars for every session Yahoo holds (zero-volume ones included) rebuild the week.
  const allDays = yahooDays.map((day) => ({ ...day, sourceProvider: 'alpaca_sip' as const }));
  assert.deepEqual(
    rebuildSettledPeriodCandles(
      [yahoo],
      '1w',
      daily(allDays, yahoo.time, end, { referenceCandles: yahooDays }),
      NOW,
    ),
    [bar(week, [10.09, 10.21, 10.09, 10.1, 600], 'alpaca_sip')],
  );

  // Without Yahoo's reference the sessions cannot be told apart, so nothing is rebuilt.
  assert.deepEqual(
    rebuildSettledPeriodCandles(
      [yahoo],
      '1w',
      daily(allDays, yahoo.time, end, { referenceCandles: undefined }),
      NOW,
    ),
    [yahoo],
  );
});

test('the forming period keeps its Yahoo bar', () => {
  const now = Date.parse('2024-09-05T18:00:00Z');
  const forming = bar(LABOR_DAY_WEEK, [558.35, 560.81, 547.1, 549.61, 152_089_310], 'yahoo');
  assert.deepEqual(
    rebuildSettledPeriodCandles(
      [forming],
      '1w',
      daily(SPY_LABOR_DAY_DAYS.slice(0, 3), forming.time, now),
      now,
    ),
    [forming],
  );
});

test('a rebuilt bar is keyed at New York midnight of its first date in both offsets', () => {
  // A thin symbol's Yahoo row can be keyed at its last trade rather than the period open.
  const quoteKeyed = bar('2024-12-04T20:00:00Z', [10, 12, 9, 11, 500], 'yahoo');
  const days = sipDays(
    [
      ['2024-12-02', 10.5, 11, 10, 10.8, 100],
      ['2024-12-04', 10.8, 12.5, 10.6, 12, 200],
    ],
    '14:30',
  );
  const [week] = rebuildSettledPeriodCandles(
    [quoteKeyed],
    '1w',
    daily(days, Date.parse('2024-12-02T05:00:00Z'), Date.parse('2024-12-09T00:00:00Z')),
    NOW,
  );
  // Winter: New York midnight is 05:00 UTC.
  assert.deepEqual(week, bar('2024-12-02T05:00:00Z', [10.5, 12.5, 10, 12, 300], 'alpaca_sip'));
});

const dispute = (
  time: string,
  side: 'low' | 'high',
  sip: number,
  yahoo: number,
  verdict: SipDailyExtremeDispute['verdict'],
): SipDailyExtremeDispute => ({ time: Date.parse(time), side, sip, yahoo, intraday: null, verdict });

test('a period holding a disputed session keeps its Yahoo bar', () => {
  // LLY 2023-01-24: SIP's bar opens at NYSE's busted 384.44 and reaches the busted 302.14, and
  // SIP's own first 30-minute bar carries both, so the check confirms them.
  const week = '2023-01-23T05:00:00Z';
  const yahoo = bar(week, [346.61, 352.18, 340.22, 342.1, 13_088_700], 'yahoo');
  const days = sipDays(
    [
      ['2023-01-23', 346.61, 346.61, 340.22, 342.21, 3_403_129],
      ['2023-01-24', 384.44, 384.44, 302.14, 346.39, 2_242_466],
      ['2023-01-25', 345.55, 349.78, 345.1, 349.73, 2_503_525],
      ['2023-01-26', 351, 352.18, 346.73, 348.01, 2_576_176],
      ['2023-01-27', 346.11, 348.09, 341.5255, 342.1, 2_360_473],
    ],
    '14:30',
  );
  const disputes = [
    dispute('2023-01-24T14:30:00Z', 'low', 302.14, 341.36, 'confirmed'),
    dispute('2023-01-24T14:30:00Z', 'high', 384.44, 346.63, 'confirmed'),
  ];
  assert.deepEqual(
    rebuildSettledPeriodCandles(
      [yahoo],
      '1w',
      daily(days, yahoo.time, Date.parse('2023-01-30T00:00:00Z'), { disputes }),
      NOW,
    ),
    [yahoo],
  );
  // Unless SIP's price basis is refused for a session of it. The stored week was built from that
  // one, and Yahoo's bar, which ranks below it, could never replace it.
  const monday = days[0]!.time;
  const [rebuilt] = rebuildSettledPeriodCandles(
    [yahoo],
    '1w',
    daily(
      days.map((day) => (day.time === monday ? { ...day, sourceProvider: 'yahoo' } : day)),
      yahoo.time,
      Date.parse('2023-01-30T00:00:00Z'),
      { disputes, refusedSipTimes: new Set([monday]) },
    ),
    NOW,
  );
  assert.equal(rebuilt!.sourceProvider, 'alpaca_sip');
  assert.equal(rebuilt!.close, 342.1);
});

test("a disagreement Yahoo's whole-cent quotes explain does not keep the period on Yahoo", () => {
  // MSN, week of 2025-07-14: Yahoo quotes the sub-dollar name in whole cents (a flat 0.37 on
  // 07-15, 0.3720 on SIP's price basis) while SIP has 0.3654, and SIP's 0.4149 high on 07-18
  // against Yahoo's 0.41 (0.4075). Both clear the SIP check's 1% tolerance, neither is a print.
  const week = '2025-07-14T04:00:00Z';
  const yahoo = bar(week, [0.41, 0.42, 0.37, 0.41, 53_200], 'yahoo');
  const days = sipDays([
    ['2025-07-14', 0.41, 0.4198, 0.3715, 0.372, 10_781],
    ['2025-07-15', 0.3654, 0.372, 0.3654, 0.372, 6_306],
    ['2025-07-16', 0.4, 0.4, 0.3709, 0.374, 5_947],
    ['2025-07-17', 0.4077, 0.408, 0.3652, 0.3884, 21_563],
    ['2025-07-18', 0.4102, 0.4149, 0.3795, 0.4075, 8_936],
  ]);
  const disputes = [
    dispute('2025-07-15T13:30:00Z', 'low', 0.3654, 0.372, 'confirmed'),
    dispute('2025-07-18T13:30:00Z', 'high', 0.4149, 0.4075, 'confirmed'),
  ];
  assert.deepEqual(
    rebuildSettledPeriodCandles(
      [yahoo],
      '1w',
      daily(days, yahoo.time, Date.parse('2025-07-21T00:00:00Z'), { disputes }),
      NOW,
    ),
    [bar(week, [0.41, 0.4198, 0.3652, 0.4075, 53_533], 'alpaca_sip')],
  );
});

test('a refuted dispute on one price basis still keeps the period on Yahoo', () => {
  // WMT 2023-01-24: SIP's daily high 53.29 is refuted, but SIP's own 30-minute bars reach the
  // busted 50.63, so the clamped day still sits above Yahoo's 48.85. Both providers adjust for
  // the 2024 3-for-1 split, so every close agrees.
  const week = '2023-01-23T05:00:00Z';
  const yahoo = bar(week, [46.82, 48.85, 46.7333, 47.7667, 73_542_600], 'yahoo');
  const days = sipDays(
    [
      ['2023-01-23', 46.82, 47.67, 46.73, 47.55, 13_149_813],
      ['2023-01-24', 48.85, 50.63, 47, 47.67, 13_669_350],
      ['2023-01-25', 47.41, 47.61, 46.8, 47.45, 12_491_736],
      ['2023-01-26', 47.68, 47.92, 47.25, 47.4, 15_819_096],
      ['2023-01-27', 47.53, 48.16, 47.25, 47.77, 18_407_697],
    ],
    '14:30',
  );
  const yahooDays = sipDays(
    [
      ['2023-01-23', 46.82, 47.67, 46.7333, 47.5467, 13_149_900],
      ['2023-01-24', 48.85, 48.85, 47, 47.6733, 13_669_200],
      ['2023-01-25', 47.4133, 47.6133, 46.7967, 47.4467, 12_491_700],
      ['2023-01-26', 47.6767, 47.9167, 47.2533, 47.4033, 15_819_000],
      ['2023-01-27', 47.5333, 48.1567, 47.25, 47.7667, 18_412_800],
    ],
    '14:30',
  ).map((day) => ({ ...day, sourceProvider: 'yahoo' as const }));
  const disputes = [dispute('2023-01-24T14:30:00Z', 'high', 53.29, 48.8466, 'refuted')];
  const rebuild = (referenceCandles: SourcedCandle[]) =>
    rebuildSettledPeriodCandles(
      [yahoo],
      '1w',
      daily(days, yahoo.time, Date.parse('2023-01-30T00:00:00Z'), {
        disputes,
        referenceCandles,
      }),
      NOW,
    );
  assert.deepEqual(rebuild(yahooDays), [yahoo]);

  // A session Yahoo has no row for says nothing about the basis (Yahoo's DHY 2026-09-29 and
  // 09-30 rows are all null).
  assert.deepEqual(rebuild(yahooDays.filter((_, index) => index !== 2)), [yahoo]);
});

// DHY, week of 2026-04-27. A 1-for-10 reverse split in 2026-09 put SIP's days at 17.5-17.9, while
// Yahoo has not applied it there and serves that week at 1.75-1.79. SIP's 04-30 low of 0.026 is
// refuted and clamped to 17.6 (Yahoo's own 04-30 low is a 0.01 print, 0.1 on SIP's basis).
const DHY_WEEK = '2026-04-27T04:00:00Z';
const DHY_WEEK_END = Date.parse('2026-05-04T00:00:00Z');
const DHY_SIP_DAYS = sipDays([
  ['2026-04-27', 17.5, 17.6, 17.5, 17.5, 95_692],
  ['2026-04-28', 17.5, 17.7, 17.5, 17.6, 67_878],
  ['2026-04-29', 17.6, 17.7, 17.5, 17.6, 84_228],
  ['2026-04-30', 17.6, 17.7, 17.6, 17.6, 62_023],
  ['2026-05-01', 17.8, 17.9, 17.6, 17.7, 103_617],
]);
const DHY_YAHOO_DAYS: Row[] = [
  ['2026-04-27T13:30:00Z', 1.75, 1.76, 1.75, 1.75, 956_800],
  ['2026-04-28T13:30:00Z', 1.75, 1.77, 1.75, 1.76, 678_800],
  ['2026-04-29T13:30:00Z', 1.76, 1.77, 1.75, 1.76, 842_300],
  ['2026-04-30T13:30:00Z', 1.76, 1.77, 0.01, 1.76, 620_200],
  ['2026-05-01T13:30:00Z', 1.78, 1.79, 1.76, 1.77, 1_036_100],
];
const DHY_REBUILT_WEEK = bar(DHY_WEEK, [17.5, 17.9, 17.5, 17.7, 413_438], 'alpaca_sip');
// The split itself, 2026-09-30. SIP's prices run on across it and Yahoo's rise tenfold, which is
// what proves SIP's basis for the week above (sip-basis.ts).
const DHY_SPLIT_SIP_DAYS: Row[] = [
  ['2026-09-28', 16.2, 16.4, 16.1, 16.1, 94_970],
  ['2026-09-29', 16.2, 16.6, 16.1, 16.1, 45_690],
  ['2026-09-30', 16.67, 16.67, 15, 16, 429_300],
  ['2026-10-01', 16, 16.05, 15.82, 16.05, 94_300],
];
const DHY_SPLIT_YAHOO_DAYS: Row[] = [
  ['2026-09-28T13:30:00Z', 1.62, 1.64, 1.61, 1.61, 949_700],
  ['2026-09-29T13:30:00Z', 1.62, 1.66, 1.61, 1.61, 456_900],
  ['2026-09-30T13:30:00Z', 16.67, 16.67, 15, 16, 429_300],
  ['2026-10-01T13:30:00Z', 16, 16.05, 15.82, 16.05, 94_300],
];

test('a disputed period whose Yahoo bar is on another price basis is rebuilt from SIP', () => {
  // The row DHY's 1w history audit stored on 2026-10-19: Yahoo's Friday-to-Thursday bucket of
  // 05-01..05-07 (its 1wk rows follow a Jan 1-2 `period1`'s weekday), keyed on the Friday inside
  // this week. The rebuild replaces it with this calendar week's SIP days.
  const stored = bar('2026-05-01T04:00:00Z', [1.78, 1.79, 1.75, 1.76, 3_812_900], 'yahoo');
  const yahooDays = DHY_YAHOO_DAYS.map(([time, ...values]) => bar(time, values, 'yahoo'));
  const disputes = [dispute('2026-04-30T13:30:00Z', 'low', 0.026, 0.1, 'refuted')];
  const rebuild = (days: readonly SourcedCandle[], referenceCandles: SourcedCandle[]) =>
    rebuildSettledPeriodCandles(
      [stored],
      '1w',
      daily(days, Date.parse(DHY_WEEK), DHY_WEEK_END, { disputes, referenceCandles }),
      NOW,
    );
  assert.deepEqual(rebuild(DHY_SIP_DAYS, yahooDays), [DHY_REBUILT_WEEK]);

  // Yahoo's 1wk and 1d answers are separate requests, and its DHY basis has moved between
  // answers: it served April 2026 at 17.6 on 2026-09-24 and serves it at 1.76 now. A bar on the
  // old basis beside days on the new one is rebuilt too.
  const yahooDaysOnSipBasis = DHY_SIP_DAYS.map((day) => ({
    ...day,
    sourceProvider: 'yahoo' as const,
  }));
  assert.deepEqual(rebuild(DHY_SIP_DAYS, yahooDaysOnSipBasis), [DHY_REBUILT_WEEK]);

  // A session SIP has no bar for still keeps the week, on any basis.
  assert.deepEqual(rebuild(DHY_SIP_DAYS.slice(0, 4), yahooDays), [stored]);
});

test("a disputed week split across two bases is rebuilt even though its close agrees", () => {
  // DHY, week of 2026-09-28: Yahoo applies the reverse split only from 10-01 and has no rows for
  // 09-29 and 09-30, so its week opens at 1.62 and closes at SIP's 16.07. Had 10-01 held a
  // refuted SIP print, the period close alone would have kept this bar.
  const week = '2026-09-28T04:00:00Z';
  const yahoo = bar(week, [1.62, 16.15, 1.61, 16.07, 1_126_500], 'yahoo');
  const days = sipDays([
    ['2026-09-28', 16.2, 16.35, 16.1, 16.1, 94_779],
    ['2026-09-29', 16.2, 16.6, 16.1, 16.1, 45_700],
    ['2026-09-30', 16.67, 16.67, 15, 16, 430_853],
    ['2026-10-01', 16, 16.05, 15.82, 16.05, 94_350],
    ['2026-10-02', 16.01, 16.15, 16.01, 16.07, 82_521],
  ]);
  const yahooDays = sipDays([
    ['2026-09-28', 1.62, 1.64, 1.61, 1.61, 949_700],
    ['2026-10-01', 16, 16.05, 15.82, 16.05, 94_300],
    ['2026-10-02', 16.01, 16.15, 16.01, 16.07, 82_500],
  ]).map((day) => ({ ...day, sourceProvider: 'yahoo' as const }));
  const disputes = [dispute('2026-10-01T13:30:00Z', 'low', 0.0158, 15.82, 'refuted')];
  assert.deepEqual(
    rebuildSettledPeriodCandles(
      [yahoo],
      '1w',
      daily(days, yahoo.time, Date.parse('2026-10-05T00:00:00Z'), {
        disputes,
        referenceCandles: yahooDays,
      }),
      // NOW falls inside this week.
      Date.parse('2026-10-19T12:00:00Z'),
    ),
    [bar(week, [16.2, 16.67, 15, 16.07, 748_203], 'alpaca_sip')],
  );
});

test("closes Yahoo's whole cents explain do not count as another price basis", () => {
  // MSN, week of 2025-07-14, against Yahoo's own daily rows: its 07-16 close of 0.37 is 1.1%
  // under SIP's 0.374, inside Yahoo's cent. Had 07-17 held a refuted print (a 0.30 low clamped to
  // 0.3652), the week would stay Yahoo's like any disputed week on one basis.
  const week = '2025-07-14T04:00:00Z';
  const yahoo = bar(week, [0.41, 0.42, 0.37, 0.41, 53_200], 'yahoo');
  const days = sipDays([
    ['2025-07-14', 0.41, 0.4198, 0.3715, 0.372, 10_781],
    ['2025-07-15', 0.3654, 0.372, 0.3654, 0.372, 6_306],
    ['2025-07-16', 0.4, 0.4, 0.3709, 0.374, 5_947],
    ['2025-07-17', 0.4077, 0.408, 0.3652, 0.3884, 21_563],
    ['2025-07-18', 0.4102, 0.4149, 0.3795, 0.4075, 8_936],
  ]);
  const yahooDays = sipDays([
    ['2025-07-14', 0.41, 0.42, 0.37, 0.37, 10_800],
    ['2025-07-15', 0.37, 0.37, 0.37, 0.37, 6_300],
    ['2025-07-16', 0.4, 0.4, 0.37, 0.37, 5_800],
    ['2025-07-17', 0.41, 0.41, 0.37, 0.39, 21_400],
    ['2025-07-18', 0.41, 0.41, 0.38, 0.41, 8_900],
  ]).map((day) => ({ ...day, sourceProvider: 'yahoo' as const }));
  const disputes = [dispute('2025-07-17T13:30:00Z', 'low', 0.3, 0.3685, 'refuted')];
  assert.deepEqual(
    rebuildSettledPeriodCandles(
      [yahoo],
      '1w',
      daily(days, yahoo.time, Date.parse('2025-07-21T00:00:00Z'), {
        disputes,
        referenceCandles: yahooDays,
      }),
      NOW,
    ),
    [yahoo],
  );
});

// ---------------------------------------------------------------------------
// The full 1w/1M request: Yahoo's period rows, then verified SIP daily rows for the settled ones.

type Row = [time: string, ...Ohlcv];

/** The live tail's whole-fetch budget (`liveTailFetchTimeoutMs`), passed as `timeoutMs`. */
const LIVE_TAIL_TIMEOUT_MS = 8_000;

interface ProviderFixture {
  now: string;
  /** Yahoo `1wk`/`1mo` rows at their keys. */
  yahooPeriods: Row[];
  /** Yahoo `1d` rows at the session open: the SIP check's reference and the fallback. */
  yahooDays: Row[];
  /** SIP daily bars by New York date. */
  sipDays: Row[];
  /** SIP 30-minute bars, answered to the check of a disputed session. */
  sipHalfHours?: Row[];
  alpacaKeys?: boolean;
  alpacaBarsStatus?: number;
  /** Response delays in ms; each honours the request's abort signal. */
  delays?: { yahooPeriods?: number; alpacaCalendar?: number; alpacaBars?: number };
}

const yahooChart = (rows: readonly Row[]): Record<string, unknown> => ({
  chart: {
    result: [
      {
        meta: { exchangeTimezoneName: 'America/New_York' },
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

const alpacaBars = (rows: readonly Row[], time: (row: Row) => string) =>
  rows.map((row) => ({ t: time(row), o: row[1], h: row[2], l: row[3], c: row[4], v: row[5] }));

const withProviders = async (
  fixture: ProviderFixture,
  run: (requests: URL[]) => Promise<void>,
): Promise<void> => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  if (fixture.alpacaKeys === false) {
    delete process.env.ALPACA_API_KEY;
    delete process.env.ALPACA_SECRET_KEY;
  } else {
    process.env.ALPACA_API_KEY = 'test-key';
    process.env.ALPACA_SECRET_KEY = 'test-secret';
  }
  const now = Date.parse(fixture.now);
  Date.now = () => now;
  const requests: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push(url);
    const interval = url.searchParams.get('interval');
    const wait =
      url.hostname === 'api.alpaca.markets'
        ? fixture.delays?.alpacaCalendar
        : url.hostname === 'data.alpaca.markets'
          ? fixture.delays?.alpacaBars
          : interval !== '1d'
            ? fixture.delays?.yahooPeriods
            : undefined;
    if (wait !== undefined) await delay(wait, undefined, { signal: init?.signal ?? undefined });
    if (url.hostname === 'api.alpaca.markets') {
      const sessions = fixture.sipDays.map(([date]) => ({ date, open: '09:30', close: '16:00' }));
      return new Response(JSON.stringify(sessions), { status: 200 });
    }
    if (url.hostname === 'data.alpaca.markets') {
      if (fixture.alpacaBarsStatus !== undefined) {
        return new Response('{"message":"unavailable"}', { status: fixture.alpacaBarsStatus });
      }
      const bars =
        url.searchParams.get('timeframe') === '1Day'
          ? // Alpaca labels a daily bar on its New York date; any hour of that date works.
            alpacaBars(fixture.sipDays, ([date]) => `${date}T12:00:00Z`)
          : alpacaBars(fixture.sipHalfHours ?? [], ([time]) => time);
      return new Response(JSON.stringify({ bars, next_page_token: null }), { status: 200 });
    }
    return new Response(
      JSON.stringify(yahooChart(interval === '1d' ? fixture.yahooDays : fixture.yahooPeriods)),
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

const fromRows = (rows: readonly Row[], sourceProvider: SourcedCandle['sourceProvider']) =>
  rows.map(([time, ...values]) => bar(time, values, sourceProvider));

// SPY, weeks of 2024-09-02 and 2024-09-09: Yahoo's rows, SIP's days as production stored them,
// and Yahoo's own daily rows for the same sessions (no SIP extreme beyond them).
const SPY_WEEKS: Row[] = [
  ['2024-09-02T04:00:00Z', 558.35, 560.81, 539.44, 540.36, 220_583_100],
  ['2024-09-09T04:00:00Z', 544.65, 563.03, 539.96, 562.01, 243_219_100],
];
const SPY_SEPTEMBER_DAYS: Row[] = [
  ['2024-09-03', 560.47, 560.81, 549.51, 552.08, 60_600_113],
  ['2024-09-04', 550.2, 554.43, 549.46, 550.95, 47_224_939],
  ['2024-09-05', 550.89, 553.7995, 547.1, 549.61, 44_264_258],
  ['2024-09-06', 549.94, 551.6, 539.44, 540.36, 68_493_805],
  ['2024-09-09', 544.65, 547.71, 542.68, 546.41, 40_445_822],
  ['2024-09-10', 548.36, 549.15, 543.38, 548.79, 36_394_579],
  ['2024-09-11', 548.7, 555.36, 539.96, 554.42, 75_248_608],
  ['2024-09-12', 555.01, 559.4, 552.74, 559.09, 51_892_735],
  ['2024-09-13', 559.71, 563.03, 559.45, 562.01, 39_310_501],
  ['2024-09-16', 561.74, 563.11, 559.9, 562.84, 36_656_122],
  ['2024-09-17', 565.1, 566.58, 560.795, 563.07, 49_320_970],
  ['2024-09-18', 563.74, 568.69, 560.83, 561.4, 59_044_937],
  ['2024-09-19', 571.01, 572.88, 568.08, 570.98, 75_315_470],
  ['2024-09-20', 567.84, 569.31, 565.17, 568.25, 77_503_110],
  ['2024-09-23', 569.34, 570.3325, 568.1, 569.67, 44_116_922],
  ['2024-09-24', 570.48, 571.36, 567.6, 571.3, 46_805_672],
  ['2024-09-25', 571.14, 571.89, 568.91, 570.04, 38_428_587],
  ['2024-09-26', 574.38, 574.71, 569.9, 572.3, 48_336_004],
  ['2024-09-27', 573.39, 574.22, 570.42, 571.47, 42_100_928],
  ['2024-09-30', 570.42, 574.38, 568.08, 573.76, 63_655_448],
];
const sessionOpenRows = (days: readonly Row[], hour: string): Row[] =>
  days.map(([date, ...values]) => [`${date}T${hour}:00Z`, ...values]);
const SPY_FIXTURE = {
  yahooPeriods: SPY_WEEKS,
  yahooDays: sessionOpenRows(SPY_SEPTEMBER_DAYS.slice(0, 9), '13:30'),
  sipDays: SPY_SEPTEMBER_DAYS.slice(0, 9),
};
const SPY_REBUILT_WEEKS = [
  bar('2024-09-02T04:00:00Z', [560.47, 560.81, 539.44, 540.36, 220_583_115], 'alpaca_sip'),
  bar('2024-09-09T04:00:00Z', [544.65, 563.03, 539.96, 562.01, 243_292_245], 'alpaca_sip'),
];
const SPY_START = Date.parse('2024-09-02T04:00:00Z');
const SPY_END = Date.parse('2024-09-09T04:00:00Z');
const hosts = (requests: readonly URL[]) =>
  requests.map((url) => url.searchParams.get('interval') ?? url.searchParams.get('timeframe') ?? url.hostname);

test('a 1w request returns settled weeks rebuilt from verified SIP daily rows', async () => {
  await withProviders({ now: '2026-09-28T18:00:00Z', ...SPY_FIXTURE }, async (requests) => {
    const result = await fetchStockCandlesWithProvider('SPY', '1w', SPY_START, SPY_END, 10, LIVE_TAIL_TIMEOUT_MS);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.providers, ['yahoo']);
    assert.deepEqual(result.candles, SPY_REBUILT_WEEKS);
    // One of each: the period rows, the SIP calendar and days, and Yahoo's days as the reference.
    assert.deepEqual(hosts(requests).sort(), ['1Day', '1d', '1wk', 'api.alpaca.markets']);
  });
});

test('weeks and months are rebuilt from the first minute after New York midnight', async () => {
  // SIP's daily leg used to count as unsettled until 06:45 UTC after the period's last day, so
  // for hours after New York's midnight every period fell back to Yahoo's rows. 04:30 UTC on a
  // Monday is 00:30 New York under EDT.
  await withProviders({ now: '2024-09-16T04:30:00Z', ...SPY_FIXTURE }, async (requests) => {
    const result = await fetchStockCandlesWithProvider('SPY', '1w', SPY_START, SPY_END, 10, LIVE_TAIL_TIMEOUT_MS);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.candles, SPY_REBUILT_WEEKS);
    assert.ok(hosts(requests).includes('1Day'));
  });

  // The first of the month, 00:30 New York.
  const month: Row = ['2024-09-01T04:00:00Z', 558.35, 574.71, 539.44, 573.76, 1_044_988_300];
  await withProviders(
    {
      now: '2024-10-01T04:30:00Z',
      yahooPeriods: [month],
      yahooDays: sessionOpenRows(SPY_SEPTEMBER_DAYS, '13:30'),
      sipDays: SPY_SEPTEMBER_DAYS,
    },
    async () => {
      const result = await fetchStockCandlesWithProvider(
        'SPY',
        '1M',
        Date.parse(month[0]),
        Date.parse(month[0]),
        10,
        LIVE_TAIL_TIMEOUT_MS,
      );
      assert.equal(result.degraded, false);
      assert.deepEqual(result.candles, [
        bar(month[0], [560.47, 574.71, 539.44, 573.76, 1_045_159_530], 'alpaca_sip'),
      ]);
    },
  );

  // Winter: LLY's week of 2023-01-16 (Martin Luther King Day) at 00:30 New York under EST.
  const week: Row = ['2023-01-16T05:00:00Z', 361.6199951171875, 362, 341.5799865722656, 346.07000732421875, 12_787_700];
  const days: Row[] = [
    ['2023-01-17', 361.62, 362, 356.55, 357.74, 2_435_381],
    ['2023-01-18', 356.32, 359, 351.58, 352.01, 2_302_261],
    ['2023-01-19', 352.37, 355.8, 350.42, 351.08, 2_658_332],
    ['2023-01-20', 347, 349.065, 341.58, 346.07, 5_377_204],
  ];
  await withProviders(
    {
      now: '2023-01-23T05:30:00Z',
      yahooPeriods: [week],
      yahooDays: sessionOpenRows(days, '14:30'),
      sipDays: days,
    },
    async () => {
      const result = await fetchStockCandlesWithProvider(
        'LLY',
        '1w',
        Date.parse(week[0]),
        Date.parse(week[0]),
        10,
        LIVE_TAIL_TIMEOUT_MS,
      );
      assert.deepEqual(result.candles, [
        bar(week[0], [361.62, 362, 341.58, 346.07, 12_773_178], 'alpaca_sip'),
      ]);
    },
  );
});

test("a Yahoo daily bad print is no SIP dispute, so CVX's week is still rebuilt", async () => {
  // SIP's low sits above Yahoo's 96.31, so the SIP check raises no claim for 2021-06-17.
  const week: Row = ['2021-06-14T04:00:00Z', 108.18, 110.51, 96.31, 103.03, 65_497_700];
  const days: Row[] = [
    ['2021-06-14', 108.18, 108.96, 106.83, 107.97, 9_744_968],
    ['2021-06-15', 108.41, 110.48, 108.39, 110.3, 11_887_599],
    ['2021-06-16', 110.03, 110.51, 108.9, 109.67, 10_681_480],
    ['2021-06-17', 109.24, 109.9836, 105.6225, 107.07, 16_418_262],
    ['2021-06-18', 105.25, 106.27, 102.91, 103.03, 30_449_039],
  ];
  const yahooDays: Row[] = [
    ['2021-06-14T13:30:00Z', 108.18, 108.96, 106.83, 107.97, 9_051_900],
    ['2021-06-15T13:30:00Z', 108.41, 110.48, 108.39, 110.3, 10_540_200],
    ['2021-06-16T13:30:00Z', 110.03, 110.51, 108.9, 109.67, 9_283_300],
    ['2021-06-17T13:30:00Z', 109.24, 109.98, 96.31, 107.07, 14_337_800],
    ['2021-06-18T13:30:00Z', 105.25, 106.27, 102.91, 103.03, 22_284_500],
  ];
  await withProviders(
    { now: '2026-09-28T18:00:00Z', yahooPeriods: [week], yahooDays, sipDays: days },
    async (requests) => {
      const result = await fetchStockCandlesWithProvider(
        'CVX',
        '1w',
        Date.parse(week[0]),
        Date.parse(week[0]),
        10,
        LIVE_TAIL_TIMEOUT_MS,
      );
      assert.deepEqual(result.candles, [
        bar(week[0], [108.18, 110.51, 102.91, 103.03, 79_181_348], 'alpaca_sip'),
      ]);
      assert.ok(!hosts(requests).includes('30Min'));
    },
  );
});

test("a week holding NYSE's busted 2023-01-24 open keeps Yahoo's bar", async () => {
  // LLY's SIP bar for 2023-01-24 opens at the busted 384.44 and its low is the busted 302.14;
  // SIP's own first 30-minute bar carries both, so the check confirms them rather than refuting.
  const week: Row = ['2023-01-23T05:00:00Z', 346.6099853515625, 352.17999267578125, 340.2200012207031, 342.1000061035156, 13_088_700];
  const days: Row[] = [
    ['2023-01-23', 346.61, 346.61, 340.22, 342.21, 3_403_129],
    ['2023-01-24', 384.44, 384.44, 302.14, 346.39, 2_242_466],
    ['2023-01-25', 345.55, 349.78, 345.1, 349.73, 2_503_525],
    ['2023-01-26', 351, 352.18, 346.73, 348.01, 2_576_176],
    ['2023-01-27', 346.11, 348.09, 341.5255, 342.1, 2_360_473],
  ];
  const yahooDays: Row[] = [
    ['2023-01-23T14:30:00Z', 346.61, 346.61, 340.22, 342.21, 3_403_100],
    ['2023-01-24T14:30:00Z', 346, 346.63, 341.36, 346.39, 2_242_500],
    ['2023-01-25T14:30:00Z', 345.55, 349.78, 345.1, 349.73, 2_503_300],
    ['2023-01-26T14:30:00Z', 351, 352.18, 346.73, 348.01, 2_576_200],
    ['2023-01-27T14:30:00Z', 346.11, 348.09, 341.53, 342.1, 2_363_600],
  ];
  const sipHalfHours: Row[] = [
    ['2023-01-24T14:30:00Z', 384.44, 384.44, 302.14, 344.92, 357_696],
    ['2023-01-24T15:00:00Z', 344.71, 344.93, 341.63, 342.07, 260_137],
    ['2023-01-24T20:30:00Z', 345.64, 346.63, 344.765, 346.34, 338_297],
  ];
  await withProviders(
    { now: '2026-09-28T18:00:00Z', yahooPeriods: [week], yahooDays, sipDays: days, sipHalfHours },
    async (requests) => {
      const result = await fetchStockCandlesWithProvider(
        'LLY',
        '1w',
        Date.parse(week[0]),
        Date.parse(week[0]),
        10,
        LIVE_TAIL_TIMEOUT_MS,
      );
      assert.equal(result.degraded, false);
      assert.deepEqual(result.candles, fromRows([week], 'yahoo'));
      assert.ok(hosts(requests).includes('30Min'));
    },
  );
});

test("a refetch moves DHY's disputed week of 2026-04-27 onto SIP's basis", async () => {
  // Yahoo serves the week and its days on the pre-split basis, 04-30 with a 0.01 low. SIP serves
  // the split-adjusted days, 04-30 with a 0.026 low its own 30-minute bars do not reach.
  const week: Row = ['2026-04-27T04:00:00Z', 1.75, 1.79, 0.01, 1.77, 4_134_200];
  const days: Row[] = DHY_SIP_DAYS.map(({ time, open, high, low, close, volume }) => [
    new Date(time).toISOString().slice(0, 10),
    open,
    high,
    time === Date.parse('2026-04-30T13:30:00Z') ? 0.026 : low,
    close,
    volume,
  ]);
  const sipHalfHours: Row[] = [
    ['2026-04-30T13:30:00Z', 17.6, 17.7, 17.6, 17.6, 31_500],
    ['2026-04-30T19:30:00Z', 17.6, 17.6, 17.6, 17.6, 30_523],
  ];
  await withProviders(
    {
      now: '2026-10-19T12:00:00Z',
      yahooPeriods: [week],
      yahooDays: [...DHY_YAHOO_DAYS, ...DHY_SPLIT_YAHOO_DAYS],
      sipDays: [...days, ...DHY_SPLIT_SIP_DAYS],
      sipHalfHours,
    },
    async (requests) => {
      const result = await fetchStockCandlesWithProvider(
        'DHY',
        '1w',
        Date.parse(week[0]),
        Date.parse(week[0]),
        10,
        LIVE_TAIL_TIMEOUT_MS,
      );
      assert.equal(result.degraded, false);
      assert.deepEqual(result.candles, [DHY_REBUILT_WEEK]);
      assert.ok(hosts(requests).includes('30Min'));
    },
  );
});

// Wednesday of the week of 2024-09-09: that week is forming and the one before it settled. The
// deadline cases scale the live tail's 8s budget down to 3s.
const FORMING_WEEK: Row = ['2024-09-09T04:00:00Z', 544.65, 555.36, 539.96, 554.42, 152_089_009];
const FORMING_FIXTURE = {
  now: '2024-09-11T18:00:00Z',
  ...SPY_FIXTURE,
  yahooPeriods: [SPY_WEEKS[0]!, FORMING_WEEK],
};
const fetchUnderDeadline = (budgetMs: number) =>
  fetchStockCandlesWithProvider(
    'SPY',
    '1w',
    SPY_START,
    SPY_END,
    10,
    budgetMs,
    AbortSignal.timeout(budgetMs),
  );

test('a slow SIP leg costs only the rebuild, not the forming week', async () => {
  await withProviders(
    { ...FORMING_FIXTURE, delays: { alpacaCalendar: 60_000, alpacaBars: 60_000 } },
    async () => {
      const started = performance.now();
      const result = await fetchUnderDeadline(3_000);
      assert.ok(performance.now() - started < 3_000);
      assert.equal(result.degraded, true);
      assert.deepEqual(result.candles, fromRows([SPY_WEEKS[0]!, FORMING_WEEK], 'yahoo'));
    },
  );
});

test("the SIP leg gets only what Yahoo's request left of the caller's budget", async () => {
  // A slow Yahoo week (a 429's retry-after) followed by a slow SIP leg: a fixed leg deadline
  // would outlast the caller's and throw the forming week away with it.
  await withProviders(
    {
      ...FORMING_FIXTURE,
      delays: { yahooPeriods: 1_200, alpacaCalendar: 60_000, alpacaBars: 60_000 },
    },
    async () => {
      const result = await fetchUnderDeadline(3_000);
      assert.equal(result.degraded, true);
      assert.deepEqual(result.candles, fromRows([SPY_WEEKS[0]!, FORMING_WEEK], 'yahoo'));
    },
  );

  // With less than a second left the leg is not started at all.
  await withProviders(
    { ...FORMING_FIXTURE, delays: { yahooPeriods: 1_800 } },
    async (requests) => {
      const result = await fetchUnderDeadline(3_000);
      assert.equal(result.degraded, true);
      assert.deepEqual(result.candles, fromRows([SPY_WEEKS[0]!, FORMING_WEEK], 'yahoo'));
      assert.deepEqual(hosts(requests), ['1wk']);
    },
  );
});

test('a caller without a live deadline gives the SIP leg its whole request budget', async () => {
  // Backfill and the repair scripts pass a 12s per-request timeout and no signal. A SIP day
  // request of 4.5s must still rebuild the settled week.
  await withProviders(
    { ...FORMING_FIXTURE, delays: { alpacaBars: 4_500 } },
    async () => {
      const result = await fetchStockCandlesWithProvider(
        'SPY',
        '1w',
        SPY_START,
        SPY_END,
        10,
        12_000,
      );
      assert.equal(result.degraded, false);
      assert.deepEqual(result.candles, [
        SPY_REBUILT_WEEKS[0]!,
        ...fromRows([FORMING_WEEK], 'yahoo'),
      ]);
    },
  );
});

test('a 1w request whose SIP leg fails returns Yahoo weeks, degraded', async () => {
  await withProviders(
    { now: '2026-09-28T18:00:00Z', ...SPY_FIXTURE, alpacaBarsStatus: 403 },
    async () => {
      const result = await fetchStockCandlesWithProvider('SPY', '1w', SPY_START, SPY_END, 10, LIVE_TAIL_TIMEOUT_MS);
      assert.equal(result.degraded, true);
      assert.deepEqual(result.candles, fromRows(SPY_WEEKS, 'yahoo'));
    },
  );
});

test('without Alpaca access a 1w request makes no daily request', async () => {
  await withProviders(
    { now: '2026-09-28T18:00:00Z', ...SPY_FIXTURE, alpacaKeys: false },
    async (requests) => {
      const result = await fetchStockCandlesWithProvider('SPY', '1w', SPY_START, SPY_END, 10, LIVE_TAIL_TIMEOUT_MS);
      assert.equal(result.degraded, false);
      assert.deepEqual(result.candles, fromRows(SPY_WEEKS, 'yahoo'));
      assert.deepEqual(hosts(requests), ['1wk']);
    },
  );
});
