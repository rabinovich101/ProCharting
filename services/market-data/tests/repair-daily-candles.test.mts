import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  parseDailyRepairArgs,
  planDailyCandleRepair,
  repairDailyCandles,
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

test('an off-phase row that is the only record of its session is re-keyed', () => {
  // VST's mid-session `2026-08-12T14:16:41Z`: the moving key won outright, so that day has
  // no canonical bar and deleting the row would erase the session.
  const { series, day, orphans } = withOrphanDay(canonicalSeries(10), 5, 46 * 60 * 1000 + 41_000);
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

  assert.deepEqual(plan.deleteTimes, orphans.map((row) => row.time));
  assert.deepEqual(
    plan.rekeyed,
    [{ ...orphans[0]!, time: day }],
    'the second row is redundant once the day is represented',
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
  const closes = [4, 9, 14].map((index) => offPhase(rows[index]!.time + 6.5 * 60 * 60 * 1000 + 1_000));
  const plan = planDailyCandleRepair([...rows, ...closes].sort((a, b) => a.time - b.time));

  assert.deepEqual(
    plan.deleteTimes,
    closes.map((row) => row.time),
    'three sightings of one junk phase are three junk rows, not a phase',
  );
  assert.deepEqual(plan.rekeyed, []);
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
  assert.deepEqual(summary, { series: 3, repaired: 1, deleted: 1, rekeyed: 0, failed: 1 });
});

test('parseDailyRepairArgs accepts the documented flags and rejects the rest', () => {
  assert.deepEqual(parseDailyRepairArgs([]), { limit: 5_000, sleepMs: 25, dryRun: false });
  assert.deepEqual(parseDailyRepairArgs(['--limit=10', '--sleep-ms=0', '--dry-run']), {
    limit: 10,
    sleepMs: 0,
    dryRun: true,
  });
  assert.throws(() => parseDailyRepairArgs(['--limit=0']), /--limit must be an integer/);
  assert.throws(() => parseDailyRepairArgs(['--nope']), /Unknown or malformed option/);
  assert.throws(() => parseDailyRepairArgs(['--limit=1', '--limit=2']), /Duplicate option/);
});
