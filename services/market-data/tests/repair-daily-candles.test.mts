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
  assert.deepEqual(parseDailyRepairArgs([]), { limit: null, sleepMs: 25, dryRun: false });
  assert.deepEqual(parseDailyRepairArgs(['--limit=10', '--sleep-ms=0', '--dry-run']), {
    limit: 10,
    sleepMs: 0,
    dryRun: true,
  });
  assert.throws(() => parseDailyRepairArgs(['--limit=0']), /--limit must be an integer/);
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
});
