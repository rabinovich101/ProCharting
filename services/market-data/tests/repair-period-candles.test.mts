import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  parsePeriodRepairArgs,
  periodRepairWindow,
  repairPeriodCandles,
  selectPeriodRepairKeys,
  type PeriodRepairKey,
} from '../src/repair-period-candles.ts';
import type { Db } from '../src/db.ts';

const key = (over: Partial<PeriodRepairKey> = {}): PeriodRepairKey => ({
  venue: 'stocks',
  symbol: 'APP',
  interval: '1w',
  periodOpen: Date.parse('2026-08-24T00:00:00Z'),
  survivorIsCanonical: true,
  ...over,
});

test('a weekly repair window spans exactly its seven days', () => {
  const window = periodRepairWindow(key());
  assert.equal(window.start, Date.parse('2026-08-24T00:00:00Z'));
  assert.equal(window.end, Date.parse('2026-08-31T00:00:00Z'));
});

test('a monthly repair window follows the calendar, not a fixed width', () => {
  // February is the case a 31-day width gets wrong.
  const february = periodRepairWindow(
    key({ interval: '1M', periodOpen: Date.parse('2026-02-01T00:00:00Z') }),
  );
  assert.equal(february.end, Date.parse('2026-03-01T00:00:00Z'));

  const december = periodRepairWindow(
    key({ interval: '1M', periodOpen: Date.parse('2026-12-01T00:00:00Z') }),
  );
  assert.equal(december.end, Date.parse('2027-01-01T00:00:00Z'), 'must roll the year over');
});

test('repair counts restated, empty and failed periods separately', async () => {
  const keys = [
    key({ periodOpen: Date.parse('2026-08-24T00:00:00Z') }),
    key({ periodOpen: Date.parse('2026-08-17T00:00:00Z') }),
    key({ periodOpen: Date.parse('2026-08-10T00:00:00Z') }),
  ];
  const seen: number[] = [];
  const marked: number[] = [];
  const attempted: number[] = [];

  const summary = await repairPeriodCandles(
    keys,
    {
      fetch: async (repairKey) => {
        seen.push(repairKey.periodOpen);
        if (repairKey.periodOpen === Date.parse('2026-08-17T00:00:00Z')) return false;
        if (repairKey.periodOpen === Date.parse('2026-08-10T00:00:00Z')) {
          throw new Error('upstream unavailable');
        }
        return true;
      },
      markAttempted: async (repairKey) => {
        attempted.push(repairKey.periodOpen);
      },
      markRepaired: async (repairKey) => {
        marked.push(repairKey.periodOpen);
      },
      sleep: async () => {},
    },
    0,
  );

  assert.deepEqual(summary, { processed: 3, restated: 1, empty: 1, failed: 1 });
  assert.equal(seen.length, 3, 'one upstream failure must not abort the run');
  assert.deepEqual(marked, [Date.parse('2026-08-24T00:00:00Z')]);
  assert.deepEqual(attempted, [
    Date.parse('2026-08-17T00:00:00Z'),
    Date.parse('2026-08-10T00:00:00Z'),
  ]);
});

test('a completion-marker failure leaves the period retryable', async () => {
  const summary = await repairPeriodCandles(
    [key()],
    {
      fetch: async () => true,
      markAttempted: async () => {},
      markRepaired: async () => {
        throw new Error('database unavailable');
      },
      sleep: async () => {},
    },
    0,
  );

  assert.deepEqual(summary, { processed: 1, restated: 0, empty: 0, failed: 1 });
});

test('an empty-period attempt-marker failure stays failed and retryable', async () => {
  let markerCalls = 0;
  const summary = await repairPeriodCandles(
    [key()],
    {
      fetch: async () => false,
      markAttempted: async () => {
        markerCalls += 1;
        throw new Error('database unavailable');
      },
      markRepaired: async () => {},
      sleep: async () => {},
    },
    0,
  );

  assert.deepEqual(summary, { processed: 1, restated: 0, empty: 0, failed: 1 });
  assert.equal(markerCalls, 2, 'the catch path retries recording the failed attempt once');
});

test('repair selection pages only groups without a completion marker', async () => {
  let queryText = '';
  let queryValues: unknown[] = [];
  const db = {
    query: async (text: string, values: unknown[]) => {
      queryText = text;
      queryValues = values;
      return {
        rowCount: 1,
        rows: [
          {
            venue: 'stocks',
            symbol: 'APP',
            interval: '1w',
            period_open: Date.parse('2026-08-24T00:00:00Z'),
            survivor_is_canonical: true,
          },
        ],
      };
    },
  } as unknown as Db;

  assert.deepEqual(await selectPeriodRepairKeys(db, 25), [key()]);
  assert.match(queryText, /having bool_or\(repair_completed_at is null\)/);
  assert.match(queryText, /repair_last_attempted_at/);
  assert.match(queryText, /oldest_pending_attempt asc nulls first/);
  assert.deepEqual(queryValues, [25]);
});

test('the CLI parser accepts the documented options and rejects the rest', () => {
  assert.deepEqual(parsePeriodRepairArgs(['--limit=50', '--sleep-ms=0', '--dry-run']), {
    limit: 50,
    sleepMs: 0,
    dryRun: true,
  });
  assert.throws(() => parsePeriodRepairArgs(['--limit=0']), /must be an integer >= 1/);
  assert.throws(() => parsePeriodRepairArgs(['--nope']), /Unknown or malformed option/);
  assert.throws(() => parsePeriodRepairArgs(['--limit=1', '--limit=2']), /Duplicate option/);
});
