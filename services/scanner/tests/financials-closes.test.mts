import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  chooseSettledClose,
  readNewYorkClock,
  resolvePricesBudgetMs,
  SETTLED_SIP_MINUTES,
  type SettledCloseCandidate,
} from '../src/financials-closes.ts';

/**
 * The settled-close rule and its clock. AAPL's lake rows of 2026-10-08 (340.42) and 2026-10-09
 * (336.64) are both `alpaca_sip`; KO's 2026-10-09 row (88.05) is Yahoo's.
 */

const candidate = (
  date: string,
  close: number,
  sourceProvider: string | null = 'alpaca_sip',
): SettledCloseCandidate => ({ date, close, sourceProvider });

/** New York wall time on 2026-10-09 (EDT, UTC−4). */
const fridayAt = (hours: number, minutes: number) =>
  readNewYorkClock(Date.UTC(2026, 9, 9, hours + 4, minutes));

test("today's SIP row is settled from 16:30 New York, not a minute earlier", () => {
  assert.equal(SETTLED_SIP_MINUTES, 990);
  const candidates = [candidate('2026-10-09', 336.64), candidate('2026-10-08', 340.42)];
  assert.deepEqual(chooseSettledClose(candidates, fridayAt(16, 29)), {
    date: '2026-10-08',
    close: 340.42,
  });
  assert.deepEqual(chooseSettledClose(candidates, fridayAt(16, 30)), {
    date: '2026-10-09',
    close: 336.64,
  });
  assert.deepEqual(chooseSettledClose(candidates, fridayAt(23, 59)), {
    date: '2026-10-09',
    close: 336.64,
  });
});

test("today's Yahoo row is never settled: it can be the forming bar at any hour", () => {
  const candidates = [
    candidate('2026-10-09', 88.05, 'yahoo'),
    candidate('2026-10-08', 87.77, 'yahoo'),
  ];
  for (const [hours, minutes] of [
    [10, 0],
    [16, 30],
    [23, 59],
  ]) {
    assert.deepEqual(chooseSettledClose(candidates, fridayAt(hours, minutes)), {
      date: '2026-10-08',
      close: 87.77,
    });
  }
  // A previous session is settled whoever wrote it.
  assert.deepEqual(chooseSettledClose([candidate('2026-10-08', 87.77, 'yahoo')], fridayAt(10, 0)), {
    date: '2026-10-08',
    close: 87.77,
  });
});

test('with no row for today the newest session is the settled one', () => {
  assert.deepEqual(
    chooseSettledClose(
      [candidate('2026-10-08', 340.42), candidate('2026-10-07', 336.67)],
      fridayAt(9, 0),
    ),
    { date: '2026-10-08', close: 340.42 },
  );
  // Saturday: Friday's bar is before today.
  const saturday = readNewYorkClock(Date.UTC(2026, 9, 10, 14));
  assert.equal(saturday.today, '2026-10-10');
  assert.deepEqual(
    chooseSettledClose(
      [candidate('2026-10-09', 336.64), candidate('2026-10-08', 340.42)],
      saturday,
    ),
    { date: '2026-10-09', close: 336.64 },
  );
});

test('no bars: no settled close', () => {
  assert.equal(chooseSettledClose([], fridayAt(18, 0)), null);
  // Only today's unsettled row.
  assert.equal(chooseSettledClose([candidate('2026-10-09', 336.64)], fridayAt(12, 0)), null);
});

test('the New York clock follows both DST changes and turns the date at midnight', () => {
  const read = (iso: string) => {
    const clock = readNewYorkClock(Date.parse(iso));
    return [clock.today, clock.minutesOfDay];
  };
  // Spring forward, 2026-03-08: 01:59 EST, then 03:00 EDT.
  assert.deepEqual(read('2026-03-08T06:59:00Z'), ['2026-03-08', 119]);
  assert.deepEqual(read('2026-03-08T07:00:00Z'), ['2026-03-08', 180]);
  // Fall back, 2026-11-01: 01:59 EDT, then 01:00 EST.
  assert.deepEqual(read('2026-11-01T05:59:00Z'), ['2026-11-01', 119]);
  assert.deepEqual(read('2026-11-01T06:00:00Z'), ['2026-11-01', 60]);
  // 23:59 and 00:01, summer and winter: midnight is 0, never 24.
  assert.deepEqual(read('2026-10-10T03:59:00Z'), ['2026-10-09', 1439]);
  assert.deepEqual(read('2026-10-10T04:01:00Z'), ['2026-10-10', 1]);
  assert.deepEqual(read('2026-01-15T04:59:00Z'), ['2026-01-14', 1439]);
  assert.deepEqual(read('2026-01-15T05:01:00Z'), ['2026-01-15', 1]);

  const clock = readNewYorkClock(Date.parse('2026-10-10T03:59:00Z'));
  assert.equal(clock.todayStartMs, Date.UTC(2026, 9, 9));
  assert.equal(clock.tomorrowStartMs, Date.UTC(2026, 9, 10));
});

test('the prices budget is what is left of 3 s, at most 1.5 s, skipped under 300 ms', () => {
  const start = 1_000_000;
  assert.equal(resolvePricesBudgetMs(start, start), 1_500);
  assert.equal(resolvePricesBudgetMs(start, start + 1_500), 1_500);
  assert.equal(resolvePricesBudgetMs(start, start + 2_000), 1_000);
  assert.equal(resolvePricesBudgetMs(start, start + 2_700), 300);
  assert.equal(resolvePricesBudgetMs(start, start + 2_701), null);
  assert.equal(resolvePricesBudgetMs(start, start + 2_800), null);
  assert.equal(resolvePricesBudgetMs(start, start + 10_000), null);
});
