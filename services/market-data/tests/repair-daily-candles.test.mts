import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  formatDailyRepairDryRun,
  parseDailyRepairArgs,
  planDailyCandleRepair,
  planDailyCandleRepairPreview,
  repairDailyCandles,
  selectDailyRepairKeys,
  type DailyRepairPlan,
  type DailySeriesKey,
} from '../src/repair-daily-candles.ts';
import type { SourcedCandle } from '../src/types.ts';

const DAY = 24 * 60 * 60 * 1000;
const SESSION_OPEN = Date.parse('2026-08-03T13:30:00Z');

/** `count` consecutive weekday-shaped rows on the 13:30Z New York open phase. */
const canonicalSeries = (count: number, from = SESSION_OPEN): SourcedCandle[] =>
  Array.from({ length: count }, (_unused, index) => ({
    time: from + index * DAY,
    open: 100 + index,
    high: 102 + index,
    low: 99 + index,
    close: 101 + index,
    volume: 1_000 + index,
    sourceProvider: 'yahoo' as const,
  }));

const offPhase = (time: number, volume = 5_000): SourcedCandle => ({
  time,
  open: 150,
  high: 155,
  low: 149,
  close: 154,
  volume,
  sourceProvider: 'yahoo',
});

/** A series in which one day's only record arrived under the live-quote clock. */
const withOrphanDay = (
  rows: readonly SourcedCandle[],
  index: number,
  ...offsets: number[]
): { series: SourcedCandle[]; day: number; orphans: SourcedCandle[] } => {
  const day = rows[index]!.time;
  const orphans = offsets.map((offset) => offPhase(day + offset));
  return {
    series: [...rows.slice(0, index), ...orphans, ...rows.slice(index + 1)],
    day,
    orphans,
  };
};

test('an off-phase row whose day already has a canonical bar is dropped, not merged', () => {
  // The `2026-08-24T20:00:00Z` twin. The canonical row is the later settled observation of
  // one cumulative session, so merging could only regress it.
  const rows = canonicalSeries(10);
  const twinDay = rows[4]!.time;
  const plan = planDailyCandleRepair(
    [...rows, offPhase(twinDay + 6.5 * 60 * 60 * 1000 + 1_000)].sort((a, b) => a.time - b.time),
  );

  assert.deepEqual(plan, {
    deleteTimes: [twinDay + 6.5 * 60 * 60 * 1000 + 1_000],
    rekeyed: [],
  } satisfies DailyRepairPlan);
});

test('a long-supported phase re-keys an exact-minute orphan', () => {
  // VST's mid-session `2026-08-12T14:16:41Z`: the moving key won outright, so that day has
  // no canonical bar and deleting the row would erase the session.
  const { series, day, orphans } = withOrphanDay(canonicalSeries(10), 5, 46 * 60 * 1000);
  const plan = planDailyCandleRepair(series);

  assert.deepEqual(plan.deleteTimes, [orphans[0]!.time]);
  assert.deepEqual(plan.rekeyed, [{ ...orphans[0]!, time: day }]);
});

test('two off-phase rows for one orphan day re-key once and drop the rest', () => {
  const { series, day, orphans } = withOrphanDay(
    canonicalSeries(10),
    5,
    46 * 60 * 1000,
    5 * 60 * 60 * 1000,
  );
  const plan = planDailyCandleRepair(series);

  assert.deepEqual(
    plan.deleteTimes,
    orphans.map((row) => row.time),
  );
  assert.deepEqual(
    plan.rekeyed,
    [{ ...orphans[0]!, time: day }],
    'the second row is redundant once the day is represented',
  );
});

test('a lone same-day one-hour twin is not mistaken for a DST regime', () => {
  const rows = canonicalSeries(5);
  const twin = offPhase(rows[2]!.time + 60 * 60 * 1000);

  assert.deepEqual(
    planDailyCandleRepair([...rows, twin].sort((left, right) => left.time - right.time)),
    { deleteTimes: [twin.time], rekeyed: [] },
  );
});

test('the target phase follows a DST change instead of the series average', () => {
  // EDT ends on 2026-11-01, so bars before it sit at 13:30Z and bars after it at 14:30Z.
  const edt = canonicalSeries(6, Date.parse('2026-10-26T13:30:00Z'));
  const est = canonicalSeries(6, Date.parse('2026-11-02T14:30:00Z'));
  const { series, day, orphans } = withOrphanDay(est, 3, 3 * 60 * 60 * 1000);

  const plan = planDailyCandleRepair([...edt, ...series]);
  assert.deepEqual(
    plan.rekeyed,
    [{ ...orphans[0]!, time: day }],
    'the nearest canonical neighbour carries the standard-time phase, not the daylight one',
  );
});

test('multiple orphan snapshots keep the latest close and cumulative envelope', () => {
  const rows = canonicalSeries(10);
  const { series, day, orphans } = withOrphanDay(
    rows,
    5,
    46 * 60 * 1000 + 41_000,
    5 * 60 * 60 * 1000 + 4_000,
  );
  orphans[0]!.volume = 100;
  orphans[1]!.open = 151;
  orphans[1]!.high = 160;
  orphans[1]!.low = 148;
  orphans[1]!.close = 159;
  orphans[1]!.volume = 1_000;

  const plan = planDailyCandleRepair(series);
  assert.deepEqual(
    plan.deleteTimes,
    orphans.map((row) => row.time),
  );
  assert.deepEqual(plan.rekeyed, [
    {
      ...orphans[1]!,
      time: day,
      open: orphans[0]!.open,
      high: 160,
      low: 148,
      close: 159,
      volume: 1_000,
    },
  ]);
});

test('fall and spring transition-day artifacts never displace canonical rows', () => {
  const cases = [
    [
      '2026-03-06T14:30:00Z',
      '2026-03-09T13:30:00Z',
      '2026-03-09T17:12:03Z',
      '2026-03-10T13:30:00Z',
    ],
    [
      '2026-10-30T13:30:00Z',
      '2026-11-02T14:30:00Z',
      '2026-11-02T18:12:03Z',
      '2026-11-03T14:30:00Z',
    ],
  ] as const;

  for (const [beforeTime, transitionTime, quoteTime, afterTime] of cases) {
    const before = { ...offPhase(Date.parse(beforeTime)), sourceProvider: 'yahoo' as const };
    const transition = {
      ...offPhase(Date.parse(transitionTime)),
      sourceProvider: 'yahoo' as const,
    };
    const quote = offPhase(Date.parse(quoteTime));
    const after = { ...offPhase(Date.parse(afterTime)), sourceProvider: 'yahoo' as const };
    const plan = planDailyCandleRepair([before, transition, quote, after]);

    assert.deepEqual(plan.deleteTimes, [quote.time]);
    assert.deepEqual(plan.rekeyed, []);
    assert.equal(plan.deleteTimes.includes(transition.time), false);
  }
});

test('a live-row-only DST transition with regime evidence rekeys toward the nearer phase', () => {
  const cases = [
    [
      '2026-03-06T14:30:00Z',
      '2026-03-09T17:12:03Z',
      '2026-03-09T13:30:00Z',
      '2026-03-10T13:30:00Z',
    ],
    [
      '2026-10-30T13:30:00Z',
      '2026-11-02T18:12:03Z',
      '2026-11-02T14:30:00Z',
      '2026-11-03T14:30:00Z',
    ],
  ] as const;

  for (const [beforeTime, quoteTime, targetTime, afterTime] of cases) {
    const before = offPhase(Date.parse(beforeTime));
    const priorBefore = { ...before, time: before.time - DAY };
    const quote = offPhase(Date.parse(quoteTime));
    const after = offPhase(Date.parse(afterTime));
    const plan = planDailyCandleRepair([priorBefore, before, quote, after]);

    assert.deepEqual(plan.deleteTimes, [quote.time]);
    assert.deepEqual(plan.rekeyed, [{ ...quote, time: Date.parse(targetTime) }]);
  }
});

test('a sparse singleton DST phase is preserved instead of moved to the prior day', () => {
  const rows = [
    offPhase(Date.parse('2026-03-06T14:30:00Z')),
    offPhase(Date.parse('2026-07-01T13:30:00Z')),
    offPhase(Date.parse('2026-11-02T14:30:00Z')),
  ];

  assert.deepEqual(planDailyCandleRepair(rows), { deleteTimes: [], rekeyed: [] });
});

test('a phase the series cannot judge is left untouched', () => {
  assert.deepEqual(planDailyCandleRepair([]), { deleteTimes: [], rekeyed: [] });
  assert.deepEqual(
    planDailyCandleRepair([offPhase(SESSION_OPEN + 1_000)]),
    { deleteTimes: [], rekeyed: [] },
    'a lone row has no neighbour to be foreign to',
  );

  // The newest row can legitimately be the first bar of a new DST regime, and nothing
  // after it exists yet to prove otherwise, so a trailing phase change is never touched.
  const edt = canonicalSeries(6, Date.parse('2026-10-26T13:30:00Z'));
  const firstEstBar: SourcedCandle = {
    time: Date.parse('2026-11-02T14:30:00Z'),
    open: 106,
    high: 108,
    low: 105,
    close: 107,
    volume: 1_006,
    sourceProvider: 'yahoo',
  };
  assert.deepEqual(planDailyCandleRepair([...edt, firstEstBar]), { deleteTimes: [], rekeyed: [] });
});

test('a live-quote key recurring on the same wall clock is still foreign', () => {
  // APP carried three rows at exactly 20:00:01Z, one per market close. Counting how often
  // a phase appears would have blessed that as real; only its position gives it away.
  const rows = canonicalSeries(20);
  const closes = [4, 9, 14].map((index) =>
    offPhase(rows[index]!.time + 6.5 * 60 * 60 * 1000 + 1_000),
  );
  const plan = planDailyCandleRepair([...rows, ...closes].sort((a, b) => a.time - b.time));

  assert.deepEqual(
    plan.deleteTimes,
    closes.map((row) => row.time),
    'three sightings of one junk phase are three junk rows, not a phase',
  );
  assert.deepEqual(plan.rekeyed, []);
});

test('adjacent dirty days delete only quote rows and keep every canonical key', () => {
  const rows = canonicalSeries(10);
  const quotes = [4, 5].map((index) => offPhase(rows[index]!.time + 6.5 * 60 * 60 * 1000));
  const plan = planDailyCandleRepair(
    [...rows, ...quotes].sort((left, right) => left.time - right.time),
  );

  assert.deepEqual(
    plan.deleteTimes,
    quotes.map((row) => row.time),
  );
  assert.deepEqual(plan.rekeyed, []);
  assert.equal(
    plan.deleteTimes.some((time) => rows.some((row) => row.time === time)),
    false,
  );
});

test('a short Yahoo-only A/X phase model fails closed', () => {
  const rows = canonicalSeries(3);
  const quotes = [0, 1].map((index) => offPhase(rows[index]!.time + 6.5 * 60 * 60 * 1000));

  assert.deepEqual(
    planDailyCandleRepair([...rows, ...quotes].sort((left, right) => left.time - right.time)),
    { deleteTimes: [], rekeyed: [] },
  );
});

test('a tied Yahoo-only A/X phase model remains untouched', () => {
  const rows = canonicalSeries(2);
  const quotes = rows.map((row) => offPhase(row.time + 6.5 * 60 * 60 * 1000));

  assert.deepEqual(
    planDailyCandleRepair([...rows, ...quotes].sort((left, right) => left.time - right.time)),
    { deleteTimes: [], rekeyed: [] },
  );
});

test('the same short A/X model deletes Yahoo twins when SIP anchors A', () => {
  const canonical = canonicalSeries(3).map((row) => ({
    ...row,
    sourceProvider: 'alpaca_sip' as const,
  }));
  const quotes = canonical.slice(0, 2).map((row) => offPhase(row.time + 6.5 * 60 * 60 * 1000));

  assert.deepEqual(
    planDailyCandleRepair([...canonical, ...quotes].sort((left, right) => left.time - right.time)),
    { deleteTimes: quotes.map((row) => row.time), rekeyed: [] },
  );
});

test('a weak non-seasonal tail plurality remains untouched', () => {
  const canonical = canonicalSeries(2);
  const tailPhase = Array.from({ length: 3 }, (_unused, index) =>
    offPhase(canonical[0]!.time + index * DAY + 6.5 * 60 * 60 * 1000),
  );

  assert.deepEqual(
    planDailyCandleRepair(
      [...canonical, ...tailPhase].sort((left, right) => left.time - right.time),
    ),
    { deleteTimes: [], rekeyed: [] },
  );
});

test('a supported non-hour phase regime fails closed even with a dominant phase', () => {
  const before = canonicalSeries(6, Date.parse('2026-07-27T13:30:00Z'));
  const shifted = canonicalSeries(3, Date.parse('2026-08-02T14:00:00Z'));
  const after = canonicalSeries(6, Date.parse('2026-08-05T13:30:00Z'));
  const duplicate = offPhase(before[2]!.time + 6.5 * 60 * 60 * 1000 + 1_000);

  assert.deepEqual(
    planDailyCandleRepair(
      [...before, ...shifted, ...after, duplicate].sort((left, right) => left.time - right.time),
    ),
    { deleteTimes: [], rekeyed: [] },
  );
});

test('a US quote-phase plurality cannot invert the session-open phase', () => {
  const canonical = canonicalSeries(3);
  const quotePhase = Array.from({ length: 4 }, (_unused, index) =>
    offPhase(canonical[0]!.time + (index - 1) * DAY + 6.5 * 60 * 60 * 1000),
  );

  assert.deepEqual(
    planDailyCandleRepair(
      [...canonical, ...quotePhase].sort((left, right) => left.time - right.time),
    ),
    { deleteTimes: [], rekeyed: [] },
  );
});

test('an overnight forex quote plurality cannot invert the session-open phase', () => {
  const sessionOpenRows = [
    offPhase(Date.parse('2026-08-03T21:00:00Z')),
    offPhase(Date.parse('2026-08-04T21:00:00Z')),
    offPhase(Date.parse('2026-08-05T21:00:00Z')),
  ];
  const quoteClockRows = [
    offPhase(Date.parse('2026-08-03T14:00:00Z')),
    offPhase(Date.parse('2026-08-04T14:00:00Z')),
    offPhase(Date.parse('2026-08-05T14:00:00Z')),
    offPhase(Date.parse('2026-08-06T14:00:00Z')),
  ];

  assert.deepEqual(
    planDailyCandleRepair(
      [...sessionOpenRows, ...quoteClockRows].sort((left, right) => left.time - right.time),
    ),
    { deleteTimes: [], rekeyed: [] },
  );
});

test('non-Yahoo rows are never deleted or re-keyed by the Yahoo repair', () => {
  const rows = canonicalSeries(10);
  const external = {
    ...offPhase(rows[4]!.time + 6.5 * 60 * 60 * 1000),
    sourceProvider: 'external' as const,
  };
  const plan = planDailyCandleRepair(
    [...rows, external].sort((left, right) => left.time - right.time),
  );

  assert.deepEqual(plan, { deleteTimes: [], rekeyed: [] });
  assert.equal(plan.deleteTimes.includes(external.time), false);
  assert.equal(
    plan.rekeyed.some((row) => row.time === external.time),
    false,
  );
});

test('external rows cannot outvote the Yahoo canonical phase', () => {
  const rows = canonicalSeries(3);
  const external = Array.from({ length: 4 }, (_unused, index) => ({
    ...offPhase(rows[0]!.time + index * DAY + 6.5 * 60 * 60 * 1000),
    sourceProvider: 'external' as const,
  }));

  assert.deepEqual(
    planDailyCandleRepair([...rows, ...external].sort((left, right) => left.time - right.time)),
    { deleteTimes: [], rekeyed: [] },
  );
});

// Production `1d` rows read back through `/api/stocks` on 2026-09-28, 09-01..09-16. The
// quote-clock twins were minted after the 2026-09-02 ingest fix. Provenance is inferred from
// the values: SIP prices carry a few decimals, Yahoo's are float32 noise.
type ProductionRow = [string, number, number, number, number, number, 'yahoo' | 'alpaca_sip'];
const productionSeries = (rows: readonly ProductionRow[]): SourcedCandle[] =>
  rows.map(([iso, open, high, low, close, volume, sourceProvider]) => ({
    time: Date.parse(iso),
    open,
    high,
    low,
    close,
    volume,
    sourceProvider,
  }));

const AAPL_SEPTEMBER: ProductionRow[] = [
  ['2026-09-01T13:30:00Z', 316.98, 327.3, 314.73, 325.13, 53363417, 'alpaca_sip'],
  ['2026-09-02T13:30:00Z', 326.865, 328.4, 323.53, 324.96, 33980608, 'alpaca_sip'],
  ['2026-09-03T13:30:00Z', 324.87, 330.81, 324.11, 328.21, 37422571, 'alpaca_sip'],
  ['2026-09-04T13:30:00Z', 328.305, 328.93, 317.86, 319.97, 39788274, 'alpaca_sip'],
  ['2026-09-08T13:30:00Z', 317.1, 320.7, 314.9, 316.22, 35726188, 'alpaca_sip'],
  [
    '2026-09-08T20:00:01Z',
    317.119995117188,
    320.700012207031,
    314.920013427734,
    316.220001220703,
    35028027,
    'yahoo',
  ],
  ['2026-09-09T13:30:00Z', 315.485, 319.15, 309.9, 315.34, 65803403, 'alpaca_sip'],
  ['2026-09-10T13:30:00Z', 316.67, 326.74, 316.51, 326.57, 70199906, 'alpaca_sip'],
  ['2026-09-11T13:30:00Z', 327.45, 336.22, 326.3, 332.27, 50906905, 'alpaca_sip'],
  ['2026-09-14T13:30:00Z', 334.79, 335.5, 331.34, 333.08, 39524847, 'alpaca_sip'],
  [
    '2026-09-14T20:00:01Z',
    334.829986572266,
    335.5,
    331.339996337891,
    333.079986572266,
    38702066,
    'yahoo',
  ],
  ['2026-09-15T13:30:00Z', 330.135, 331.78, 328.35, 331.34, 31882981, 'alpaca_sip'],
  ['2026-09-16T13:30:00Z', 332.53, 335.48, 330.7, 332.41, 36100868, 'alpaca_sip'],
];

const QQQ_SEPTEMBER: ProductionRow[] = [
  ['2026-09-01T13:30:00Z', 707.39, 712.3, 704.66, 707.64, 35412823, 'alpaca_sip'],
  ['2026-09-02T13:30:00Z', 707.1, 709.7988, 705.1, 709.24, 23649221, 'alpaca_sip'],
  ['2026-09-03T13:30:00Z', 710.85, 718.915, 709.69, 717.67, 29605900, 'alpaca_sip'],
  ['2026-09-04T13:30:00Z', 719.345, 721.86, 716.56, 718.96, 33032085, 'alpaca_sip'],
  ['2026-09-08T13:30:00Z', 720.909, 721.886, 715.57, 718.36, 28574813, 'alpaca_sip'],
  [
    '2026-09-08T20:00:00Z',
    720.969970703125,
    721.885986328125,
    715.570007324219,
    718.359985351562,
    27628455,
    'yahoo',
  ],
  ['2026-09-09T13:30:00Z', 716.4, 719.7, 714.02, 716.31, 26962497, 'alpaca_sip'],
  ['2026-09-10T13:30:00Z', 707.55, 712.06, 706.855, 708.69, 31606849, 'alpaca_sip'],
  ['2026-09-11T13:30:00Z', 715.68, 717.63, 713.63, 714.88, 26840235, 'alpaca_sip'],
  ['2026-09-14T13:30:00Z', 703.325, 712.95, 702.74, 709.18, 35438003, 'alpaca_sip'],
  ['2026-09-15T13:30:00Z', 708.8, 709.5299, 703.635, 704.54, 26830235, 'alpaca_sip'],
  ['2026-09-16T13:30:00Z', 708, 711.88, 700, 704.72, 35817025, 'alpaca_sip'],
];

test('the September quote-clock twins in production are deleted beside their SIP bars', () => {
  assert.deepEqual(planDailyCandleRepair(productionSeries(AAPL_SEPTEMBER)), {
    deleteTimes: [Date.parse('2026-09-08T20:00:01Z'), Date.parse('2026-09-14T20:00:01Z')],
    rekeyed: [],
  } satisfies DailyRepairPlan);
  assert.deepEqual(planDailyCandleRepair(productionSeries(QQQ_SEPTEMBER)), {
    deleteTimes: [Date.parse('2026-09-08T20:00:00Z')],
    rekeyed: [],
  } satisfies DailyRepairPlan);
});

test('the September quote-clock twins are deleted from a Yahoo-only series too', () => {
  // Without SIP anchors the phase is voted: QQQ's minute-aligned 20:00:00Z twin votes, and
  // AAPL's two 20:00:01Z twins form a repeated off-canonical phase. Every one of them has a
  // canonical twin, so neither is mistaken for a real schedule regime.
  const yahooOnly = (rows: readonly ProductionRow[]): SourcedCandle[] =>
    productionSeries(rows).map((row) => ({ ...row, sourceProvider: 'yahoo' }));

  assert.deepEqual(planDailyCandleRepair(yahooOnly(AAPL_SEPTEMBER)).deleteTimes, [
    Date.parse('2026-09-08T20:00:01Z'),
    Date.parse('2026-09-14T20:00:01Z'),
  ]);
  assert.deepEqual(planDailyCandleRepair(yahooOnly(QQQ_SEPTEMBER)).deleteTimes, [
    Date.parse('2026-09-08T20:00:00Z'),
  ]);
});

test("a thin name's only real prints replace the untraded placeholder instead of being deleted", () => {
  // AFJKR in production, 09-15..09-25. On 09-18 the canonical row is Yahoo's flat zero-volume
  // placeholder, and the session's real price (Nasdaq: 0.1234 on 794 shares; Yahoo's rollup
  // carried 09-11's 907) exists only under the 20:00:00Z quote clock. Yahoo serves AFJKR as one
  // last-print row, so nothing else would ever restore that session.
  const rows = productionSeries([
    ['2026-09-15T13:30:00Z', 0.15, 0.15, 0.15, 0.15, 0, 'yahoo'],
    ['2026-09-16T13:30:00Z', 0.15, 0.15, 0.15, 0.15, 0, 'yahoo'],
    ['2026-09-17T13:30:00Z', 0.15, 0.15, 0.15, 0.15, 0, 'yahoo'],
    ['2026-09-18T13:30:00Z', 0.15, 0.15, 0.15, 0.15, 0, 'yahoo'],
    [
      '2026-09-18T20:00:00Z',
      0.123400002717972,
      0.123400002717972,
      0.123400002717972,
      0.123400002717972,
      907,
      'yahoo',
    ],
    ['2026-09-21T13:30:00Z', 0.145, 0.145, 0.0908, 0.13, 11975, 'alpaca_sip'],
    ['2026-09-22T13:30:00Z', 0.13, 0.13, 0.13, 0.13, 0, 'yahoo'],
    ['2026-09-23T13:30:00Z', 0.092, 0.12, 0.087, 0.09, 28065, 'alpaca_sip'],
    [
      '2026-09-23T20:00:00Z',
      0.0920000001788139,
      0.119999997317791,
      0.0869999974966049,
      0.0900000035762787,
      28365,
      'yahoo',
    ],
    ['2026-09-24T13:30:00Z', 0.087, 0.087, 0.087, 0.087, 1010, 'yahoo'],
    [
      '2026-09-24T20:00:00Z',
      0.0869999974966049,
      0.0869999974966049,
      0.0869999974966049,
      0.0869999974966049,
      1010,
      'yahoo',
    ],
    ['2026-09-25T13:30:00Z', 0.087, 0.087, 0.087, 0.087, 0, 'yahoo'],
  ]);

  const { plan, rekeyMappings } = planDailyCandleRepairPreview(rows);
  assert.deepEqual(plan.deleteTimes, [
    Date.parse('2026-09-18T20:00:00Z'),
    Date.parse('2026-09-23T20:00:00Z'),
    Date.parse('2026-09-24T20:00:00Z'),
  ]);
  assert.deepEqual(plan.rekeyed, [
    {
      time: Date.parse('2026-09-18T13:30:00Z'),
      open: 0.123400002717972,
      high: 0.123400002717972,
      low: 0.123400002717972,
      close: 0.123400002717972,
      volume: 907,
      sourceProvider: 'yahoo',
    },
  ]);
  assert.deepEqual(rekeyMappings, [
    {
      sourceTime: Date.parse('2026-09-18T20:00:00Z'),
      targetTime: Date.parse('2026-09-18T13:30:00Z'),
    },
  ]);

  // A placeholder SIP settled is authoritative, and a twin with no prints proves nothing.
  const sipPlaceholder = rows.map((row) =>
    row.time === Date.parse('2026-09-18T13:30:00Z')
      ? { ...row, sourceProvider: 'alpaca_sip' as const }
      : row,
  );
  assert.deepEqual(planDailyCandleRepair(sipPlaceholder).rekeyed, []);
  const printlessTwin = rows.map((row) =>
    row.time === Date.parse('2026-09-18T20:00:00Z') ? { ...row, volume: 0 } : row,
  );
  assert.deepEqual(planDailyCandleRepair(printlessTwin).rekeyed, []);
  // The upsert never lets a legacy row replace a Yahoo one; planning it would roll back the
  // series on every run.
  const legacyTwin = rows.map((row) =>
    row.time === Date.parse('2026-09-18T20:00:00Z')
      ? { ...row, sourceProvider: 'legacy' as const }
      : row,
  );
  assert.deepEqual(planDailyCandleRepair(legacyTwin).rekeyed, []);
  assert.ok(
    planDailyCandleRepair(legacyTwin).deleteTimes.includes(Date.parse('2026-09-18T20:00:00Z')),
  );
});

test('a clean series plans no work', () => {
  assert.deepEqual(planDailyCandleRepair(canonicalSeries(400)), { deleteTimes: [], rekeyed: [] });
});

test('a forex phase is honoured rather than a New York one', () => {
  // EURUSD=X daily bars sit at 21:00Z.
  const { series, day, orphans } = withOrphanDay(
    canonicalSeries(8, Date.parse('2026-08-03T21:00:00Z')),
    4,
    90 * 60 * 1000,
  );

  assert.deepEqual(planDailyCandleRepair(series).rekeyed, [{ ...orphans[0]!, time: day }]);
});

// Production `1d` rows for two forex pairs, read back through `/api/stocks` on 2026-09-29.
// Yahoo keys FX bars at London midnight, Monday to Friday: Sun-Thu 23:00Z under BST.
type ForexRow = [string, number, number, number, number];
const forexSeries = (rows: readonly ForexRow[]): SourcedCandle[] =>
  rows.map(([iso, open, high, low, close]) => ({
    time: Date.parse(iso),
    open,
    high,
    low,
    close,
    volume: 0,
    sourceProvider: 'yahoo',
  }));

const EURUSD_SEPTEMBER: ForexRow[] = [
  ['2026-09-09T23:00:00Z', 1.16360259056091, 1.16427993774414, 1.1592857837677, 1.16338586807251],
  ['2026-09-10T23:00:00Z', 1.1611704826355, 1.16198003292084, 1.15717971324921, 1.16099524497986],
  ['2026-09-13T23:00:00Z', 1.15946066379547, 1.15955471992493, 1.15236580371857, 1.15939342975616],
  ['2026-09-14T23:00:00Z', 1.15482771396637, 1.15526807308197, 1.1527510881424, 1.15485441684723],
  ['2026-09-15T23:00:00Z', 1.15369534492493, 1.15556168556213, 1.15308332443237, 1.1537618637085],
  ['2026-09-16T23:00:00Z', 1.14681529998779, 1.14978218078613, 1.14567220211029, 1.14698624610901],
  ['2026-09-17T23:00:00Z', 1.14748644828796, 1.14942526817322, 1.14555406570435, 1.14760494232178],
  // Sunday evening, after the FX week opened and before Monday's bar.
  ['2026-09-20T21:45:07Z', 1.14902913570404, 1.14942526817322, 1.14823746681213, 1.14863312244415],
  ['2026-09-20T23:00:00Z', 1.14793431758881, 1.1494517326355, 1.14673638343811, 1.14797377586365],
  ['2026-09-21T23:00:00Z', 1.14643406867981, 1.14810562133789, 1.14314460754395, 1.14646029472351],
  ['2026-09-22T23:00:00Z', 1.14471483230591, 1.14508187770844, 1.13847243785858, 1.14479351043701],
  ['2026-09-23T23:00:00Z', 1.13829100131989, 1.13999092578888, 1.13604092597961, 1.13818728923798],
  ['2026-09-24T23:00:00Z', 1.1373587846756, 1.14116168022156, 1.13686752319336, 1.13747525215149],
  // Saturday: a stale quote after Friday's close.
  ['2026-09-26T19:04:57Z', 1.13999092578888, 1.14012086391449, 1.13999092578888, 1.14012086391449],
  ['2026-09-27T23:00:00Z', 1.13782465457916, 1.13921165466309, 1.13543462753296, 1.13779878616333],
  ['2026-09-28T23:00:00Z', 1.13726830482483, 1.13778591156006, 1.13584733009338, 1.13662195205688],
];

test('a forex weekend tick is deleted, never projected onto a bar Yahoo does not publish', () => {
  const rows = forexSeries(EURUSD_SEPTEMBER);
  const ticks = [Date.parse('2026-09-20T21:45:07Z'), Date.parse('2026-09-26T19:04:57Z')];

  assert.deepEqual(planDailyCandleRepair(rows, 'forex'), {
    deleteTimes: ticks,
    rekeyed: [],
  } satisfies DailyRepairPlan);
  // Without the venue the nearer-neighbour projection mints Saturday and Friday 23:00Z keys,
  // which are London Sunday and Saturday: the phantom bars the production dry run planned.
  assert.deepEqual(
    planDailyCandleRepair(rows).rekeyed.map((row) => new Date(row.time).toISOString()),
    ['2026-09-19T23:00:00.000Z', '2026-09-25T23:00:00.000Z'],
  );
});

const USDZAR_SEPTEMBER: ForexRow[] = [
  ['2026-09-10T23:00:00Z', 16.199499130249, 16.2203807830811, 16.0921306610107, 16.2025604248047],
  ['2026-09-13T23:00:00Z', 16.174430847168, 16.3390998840332, 16.1539001464844, 16.178279876709],
  ['2026-09-14T23:00:00Z', 16.2457504272461, 16.3441905975342, 16.2165603637695, 16.248119354248],
  ['2026-09-15T23:00:00Z', 16.2688598632812, 16.2999992370605, 16.2066993713379, 16.267240524292],
  ['2026-09-16T23:00:00Z', 16.3781700134277, 16.3838806152344, 16.2094898223877, 16.3763904571533],
  ['2026-09-17T23:00:00Z', 16.2574405670166, 16.3111896514893, 16.2168006896973, 16.2550506591797],
  ['2026-09-20T22:09:52Z', 16.2612991333008, 16.3374996185303, 16.2294406890869, 16.250509262085],
  ['2026-09-20T23:00:00Z', 16.2499504089355, 16.2779998779297, 16.2014007568359, 16.2385005950928],
  ['2026-09-21T23:00:00Z', 16.2396392822266, 16.3396301269531, 16.1781597137451, 16.2199993133545],
  ['2026-09-22T23:00:00Z', 16.1667003631592, 16.4202995300293, 16.156099319458, 16.1618003845215],
  ['2026-09-23T23:00:00Z', 16.3658409118652, 16.4720993041992, 16.3371696472168, 16.3681793212891],
  ['2026-09-24T23:00:00Z', 16.4405097961426, 16.4455299377441, 16.2763004302979, 16.4305000305176],
  ['2026-09-27T04:21:10Z', 16.2749996185303, 16.2749996185303, 16.1849994659424, 16.2749996185303],
  ['2026-09-27T08:11:53Z', 16.2749996185303, 16.2749996185303, 16.1849994659424, 16.2749996185303],
  ['2026-09-27T23:00:00Z', 16.3417892456055, 16.4568996429443, 16.3239994049072, 16.3414497375488],
  ['2026-09-28T23:00:00Z', 16.3927192687988, 16.4587001800537, 16.3826007843018, 16.399450302124],
];

test('forex weekend ticks that project onto one key are all deleted', () => {
  // USDZAR=X: two Sunday-morning ticks, both nearest to Saturday 23:00Z.
  const rows = forexSeries(USDZAR_SEPTEMBER);

  assert.deepEqual(planDailyCandleRepair(rows, 'forex'), {
    deleteTimes: [
      Date.parse('2026-09-20T22:09:52Z'),
      Date.parse('2026-09-27T04:21:10Z'),
      Date.parse('2026-09-27T08:11:53Z'),
    ],
    rekeyed: [],
  } satisfies DailyRepairPlan);
});

test('a winter forex Saturday tick is deleted at the 00:00Z phase too', () => {
  // Under GMT the same bars sit at 00:00Z, Monday to Friday.
  const weekdays = [1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 15, 16, 17, 18, 19];
  const rows: SourcedCandle[] = weekdays.map((day) => ({
    time: Date.UTC(2025, 11, day),
    open: 1.16,
    high: 1.17,
    low: 1.15,
    close: 1.165,
    volume: 0,
    sourceProvider: 'yahoo',
  }));
  const saturdayTick = { ...rows[0]!, time: Date.parse('2025-12-06T19:04:57Z') };
  const series = [...rows, saturdayTick].sort((left, right) => left.time - right.time);

  assert.deepEqual(planDailyCandleRepair(series, 'forex'), {
    deleteTimes: [saturdayTick.time],
    rekeyed: [],
  } satisfies DailyRepairPlan);
});

test('a forex orphan is never re-keyed, even on a weekday', () => {
  // Ingest now keys a weekday quote row at the period start, so one cannot become an orphan;
  // a stray that did is deleted rather than guessed onto a key.
  const rows = forexSeries(EURUSD_SEPTEMBER).filter(
    (row) =>
      row.time !== Date.parse('2026-09-22T23:00:00Z') &&
      row.time % DAY === Date.parse('2026-09-22T23:00:00Z') % DAY,
  );
  const wednesdayQuote = {
    ...rows[0]!,
    time: Date.parse('2026-09-23T14:18:32Z'),
    close: 1.1402,
  };
  const series = [...rows, wednesdayQuote].sort((left, right) => left.time - right.time);

  assert.deepEqual(planDailyCandleRepair(series, 'forex'), {
    deleteTimes: [wednesdayQuote.time],
    rekeyed: [],
  } satisfies DailyRepairPlan);
});

test('a DX-Y.NYB Sunday tick is deleted, not re-keyed beside its stray Sunday row', () => {
  // DX-Y.NYB (forex venue) as the lake holds it: bars at 04:00Z (New York midnight), Monday to
  // Friday, plus one stray Sunday row. Yahoo serves its Sunday keys only as null placeholders,
  // so a Sunday-evening tick re-keyed onto 2026-09-27T04:00Z would be a new phantom.
  const rows: SourcedCandle[] = (
    [
      [
        '2026-09-15T04:00:00Z',
        99.4800033569336,
        99.6900024414062,
        99.4800033569336,
        99.6500015258789,
      ],
      [
        '2026-09-16T04:00:00Z',
        99.6999969482422,
        100.349998474121,
        99.5400009155273,
        100.309997558594,
      ],
      [
        '2026-09-17T04:00:00Z',
        100.269996643066,
        100.370002746582,
        100.019996643066,
        100.220001220703,
      ],
      [
        '2026-09-18T04:00:00Z',
        100.23999786377,
        100.559997558594,
        100.169998168945,
        100.220001220703,
      ],
      [
        '2026-09-20T04:00:00Z',
        100.251998901367,
        100.279998779297,
        100.203002929688,
        100.261001586914,
      ],
      ['2026-09-21T04:00:00Z', 100.25, 100.449996948242, 100.180000305176, 100.430000305176],
      [
        '2026-09-22T04:00:00Z',
        100.419998168945,
        100.699996948242,
        100.309997558594,
        100.599998474121,
      ],
      [
        '2026-09-23T04:00:00Z',
        100.559997558594,
        101.230003356934,
        100.540000915527,
        101.099998474121,
      ],
      ['2026-09-24T04:00:00Z', 101.110000610352, 101.400001525879, 101, 101.290000915527],
      [
        '2026-09-25T04:00:00Z',
        101.269996643066,
        101.309997558594,
        100.870002746582,
        100.970001220703,
      ],
      [
        '2026-09-28T04:00:00Z',
        101.099998474121,
        101.309997558594,
        100.980003356934,
        101.199996948242,
      ],
    ] satisfies ForexRow[]
  ).map(([iso, open, high, low, close]) => ({
    time: Date.parse(iso),
    open,
    high,
    low,
    close,
    volume: 0,
    sourceProvider: 'yahoo',
  }));
  const sundayTick = { ...rows[9]!, time: Date.parse('2026-09-27T22:30:05Z'), close: 101.12 };
  const series = [...rows, sundayTick].sort((left, right) => left.time - right.time);

  assert.deepEqual(planDailyCandleRepair(series, 'forex'), {
    deleteTimes: [sundayTick.time],
    rekeyed: [],
  } satisfies DailyRepairPlan);
});

test('repairDailyCandles only writes for series with work and survives a failure', async () => {
  const rows = canonicalSeries(10);
  const dirty = [
    ...rows.slice(0, 5),
    offPhase(rows[4]!.time + 6.5 * 60 * 60 * 1000),
    ...rows.slice(5),
  ];
  const applied: DailySeriesKey[] = [];

  const summary = await repairDailyCandles(
    [
      { venue: 'stocks', symbol: 'CLEAN' },
      { venue: 'stocks', symbol: 'DIRTY' },
      { venue: 'stocks', symbol: 'BROKEN' },
    ],
    {
      load: async (key) => {
        if (key.symbol === 'BROKEN') throw new Error('connection reset');
        return key.symbol === 'DIRTY' ? dirty : rows;
      },
      apply: async (key) => {
        applied.push(key);
      },
      sleep: async () => {},
    },
    0,
  );

  assert.deepEqual(applied, [{ venue: 'stocks', symbol: 'DIRTY' }]);
  assert.deepEqual(summary, {
    series: 3,
    repaired: 1,
    deleted: 1,
    rekeyed: 0,
    skipped: 1,
    failed: 1,
  });
});

test('repairDailyCandles reports the plan rechecked under the apply lock', async () => {
  const dirty = canonicalSeries(10);
  dirty.splice(5, 0, offPhase(dirty[4]!.time + 6.5 * 60 * 60 * 1000));

  const summary = await repairDailyCandles(
    [{ venue: 'stocks', symbol: 'RACE' }],
    {
      load: async () => dirty,
      apply: async () => ({ deleteTimes: [], rekeyed: [] }),
      sleep: async () => {},
    },
    0,
  );

  assert.deepEqual(summary, {
    series: 1,
    repaired: 0,
    deleted: 0,
    rekeyed: 0,
    skipped: 1,
    failed: 0,
  });
});

test('dry-run output lists every deletion and every original-to-target re-key mapping', () => {
  const targetTime = Date.parse('2026-08-12T13:30:00Z');
  const firstSnapshotTime = Date.parse('2026-08-12T14:16:41Z');
  const secondSnapshotTime = Date.parse('2026-08-12T18:44:04Z');
  const redundantTime = Date.parse('2026-08-24T20:00:00Z');
  const plan: DailyRepairPlan = {
    deleteTimes: [firstSnapshotTime, secondSnapshotTime, redundantTime],
    rekeyed: [{ ...offPhase(secondSnapshotTime), time: targetTime }],
  };

  assert.equal(
    formatDailyRepairDryRun({ venue: 'stocks', symbol: 'VST' }, plan, [
      { sourceTime: firstSnapshotTime, targetTime },
      { sourceTime: secondSnapshotTime, targetTime },
    ]),
    '[repair-daily] would drop 3 and re-key 1 row(s) for stocks:VST: ' +
      'delete-times=2026-08-12T14:16:41.000Z, 2026-08-12T18:44:04.000Z, ' +
      '2026-08-24T20:00:00.000Z; ' +
      're-key-mappings=2026-08-12T14:16:41.000Z -> 2026-08-12T13:30:00.000Z, ' +
      '2026-08-12T18:44:04.000Z -> 2026-08-12T13:30:00.000Z',
  );
});

test('dry-run provenance does not mislabel a delete-only row as a re-key source', () => {
  const canonicalBefore = offPhase(Date.parse('2026-01-02T13:30:00Z'));
  const deleteOnly = offPhase(Date.parse('2026-01-02T14:31:01Z'));
  const rekeySource = offPhase(Date.parse('2026-01-03T13:31:01Z'));
  const canonicalAfter = offPhase(Date.parse('2026-01-03T14:30:00Z'));
  const targetTime = Date.parse('2026-01-02T14:30:00Z');
  const preview = planDailyCandleRepairPreview([
    canonicalBefore,
    deleteOnly,
    rekeySource,
    canonicalAfter,
  ]);

  assert.deepEqual(preview.rekeyMappings, [{ sourceTime: rekeySource.time, targetTime }]);
  assert.equal(
    formatDailyRepairDryRun(
      { venue: 'forex', symbol: 'SAFE' },
      preview.plan,
      preview.rekeyMappings,
    ),
    '[repair-daily] would drop 2 and re-key 1 row(s) for forex:SAFE: ' +
      'delete-times=2026-01-02T14:31:01.000Z, 2026-01-03T13:31:01.000Z; ' +
      're-key-mappings=2026-01-03T13:31:01.000Z -> 2026-01-02T14:30:00.000Z',
  );
});

test('parseDailyRepairArgs accepts the documented flags and rejects the rest', () => {
  assert.deepEqual(parseDailyRepairArgs([]), {
    limit: null,
    sleepMs: 25,
    dryRun: false,
    venue: null,
  });
  assert.deepEqual(
    parseDailyRepairArgs(['--limit=10', '--sleep-ms=0', '--venue=stocks', '--dry-run']),
    { limit: 10, sleepMs: 0, dryRun: true, venue: 'stocks' },
  );
  assert.throws(() => parseDailyRepairArgs(['--limit=0']), /--limit must be an integer/);
  assert.throws(() => parseDailyRepairArgs(['--venue=crypto']), /--venue must be one of/);
  assert.throws(() => parseDailyRepairArgs(['--nope']), /Unknown or malformed option/);
  assert.throws(() => parseDailyRepairArgs(['--limit=1', '--limit=2']), /Duplicate option/);
});

test('selectDailyRepairKeys leaves the default scan uncapped', async () => {
  const rows = Array.from({ length: 5_001 }, (_unused, index) => ({
    venue: 'stocks',
    symbol: `SYMBOL-${index}`,
  }));
  let parameters: readonly unknown[] | undefined;
  const db = {
    query: async (_query: string, values: readonly unknown[]) => {
      parameters = values;
      return { rows };
    },
  } as unknown as Parameters<typeof selectDailyRepairKeys>[0];

  const keys = await selectDailyRepairKeys(db, null);
  assert.equal(keys.length, 5_001);
  assert.equal(parameters?.[0], null);
  assert.equal(parameters?.[3], null, 'no venue means every venue');
});

test('selectDailyRepairKeys scopes the scan to one venue', async () => {
  // Forex quote-clock rows sit before the next session, not after the last one, so the
  // planner's orphan re-key would land them on a weekend key Yahoo never publishes. A
  // stocks-only run keeps that out of an apply.
  let query = '';
  let parameters: readonly unknown[] | undefined;
  const db = {
    query: async (text: string, values: readonly unknown[]) => {
      query = text;
      parameters = values;
      return { rows: [] };
    },
  } as unknown as Parameters<typeof selectDailyRepairKeys>[0];

  await selectDailyRepairKeys(db, null, 'stocks');
  assert.equal(parameters?.[3], 'stocks');
  assert.match(query, /venue = \$4/);
});
