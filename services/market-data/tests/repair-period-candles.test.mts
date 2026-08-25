import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  parsePeriodRepairArgs,
  periodRepairWindow,
  repairPeriodCandles,
  type PeriodRepairKey,
} from '../src/repair-period-candles.ts';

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

  const summary = await repairPeriodCandles(
    keys,
    {
      fetch: async (repairKey) => {
        seen.push(repairKey.periodOpen);
        if (repairKey.periodOpen === Date.parse('2026-08-17T00:00:00Z')) return 0;
        if (repairKey.periodOpen === Date.parse('2026-08-10T00:00:00Z')) {
          throw new Error('upstream unavailable');
        }
        return 1;
      },
      sleep: async () => {},
    },
    0,
  );

  assert.deepEqual(summary, { processed: 3, restated: 1, empty: 1, failed: 1 });
  assert.equal(seen.length, 3, 'one upstream failure must not abort the run');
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
