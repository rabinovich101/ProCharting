import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  periodChangePercent,
  resolvePreviousPeriodClose,
} from '../../../packages/scanner-core/src/index.ts';

const NEW_YORK = 'America/New_York';
const close = (actual: number | undefined, expected: number) =>
  assert.ok(actual !== undefined && Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

// AVGO on 2026-12-10, from production's 1w and 1M rows: the week's bar is keyed 2026-12-07 and the
// month's 2026-12-01, both New York midnight, each with the previous bar's close in previous_values.
const AVGO_DAILY = Date.UTC(2026, 11, 10, 14, 30);
const AVGO_WEEK = { time: 1796619600000, close: 316.37, previousClose: 317.18 };
const AVGO_MONTH = { time: 1796101200000, close: 316.37, previousClose: 324.3 };

test('AVGO: the previous week and month closes TradingView reports as close[1]|1W and close[1]|1M', () => {
  const week = resolvePreviousPeriodClose(AVGO_DAILY, AVGO_WEEK, 'week', NEW_YORK);
  const month = resolvePreviousPeriodClose(AVGO_DAILY, AVGO_MONTH, 'month', NEW_YORK);
  assert.equal(week, 317.18);
  assert.equal(month, 324.3);
  // TradingView showed +2.40 and +0.15 at 324.79.
  assert.equal(periodChangePercent(324.79, week)!.toFixed(2), '2.40');
  assert.equal(periodChangePercent(324.79, month)!.toFixed(2), '0.15');
  // The stored 1w row's own change agrees: 316.37 against 317.18 is -0.2554 %.
  assert.equal(periodChangePercent(316.37, week)!.toFixed(4), '-0.2554');
});

test('the bar of the period before is read for its own close; an older or later bar gives nothing', () => {
  const previousWeek = { time: AVGO_WEEK.time - 7 * 86_400_000, close: 317.18, previousClose: 300 };
  assert.equal(resolvePreviousPeriodClose(AVGO_DAILY, previousWeek, 'week', NEW_YORK), 317.18);
  const twoWeeksBack = { ...previousWeek, time: previousWeek.time - 7 * 86_400_000 };
  assert.equal(resolvePreviousPeriodClose(AVGO_DAILY, twoWeeksBack, 'week', NEW_YORK), undefined);
  const nextWeek = { ...previousWeek, time: AVGO_WEEK.time + 7 * 86_400_000 };
  assert.equal(resolvePreviousPeriodClose(AVGO_DAILY, nextWeek, 'week', NEW_YORK), undefined);

  const previousMonth = { time: Date.UTC(2026, 10, 1, 4), close: 324.3, previousClose: 280 };
  assert.equal(resolvePreviousPeriodClose(AVGO_DAILY, previousMonth, 'month', NEW_YORK), 324.3);
  const twoMonthsBack = { time: Date.UTC(2026, 9, 1, 4), close: 280, previousClose: 270 };
  assert.equal(resolvePreviousPeriodClose(AVGO_DAILY, twoMonthsBack, 'month', NEW_YORK), undefined);
});

test('a missing row or reference gives no value', () => {
  assert.equal(resolvePreviousPeriodClose(AVGO_DAILY, undefined, 'week', NEW_YORK), undefined);
  assert.equal(
    resolvePreviousPeriodClose(AVGO_DAILY, { time: AVGO_WEEK.time, close: 316.37 }, 'week', NEW_YORK),
    undefined,
  );
  assert.equal(
    resolvePreviousPeriodClose(AVGO_DAILY, { ...AVGO_WEEK, previousClose: 0 }, 'week', NEW_YORK),
    undefined,
  );
  assert.equal(periodChangePercent(0, 317.18), undefined);
  assert.equal(periodChangePercent(324.79, undefined), undefined);
});

test('a week boundary is New York’s: Sunday evening there is Monday in UTC', () => {
  // Sunday 2026-12-06 22:00 New York is Monday 2026-12-07 03:00 UTC.
  const sundayEvening = Date.UTC(2026, 11, 7, 3);
  const weekOfNov30 = { time: Date.UTC(2026, 10, 30, 5), close: 100, previousClose: 90 };
  assert.equal(resolvePreviousPeriodClose(sundayEvening, weekOfNov30, 'week', NEW_YORK), 90);
  assert.equal(resolvePreviousPeriodClose(sundayEvening, weekOfNov30, 'week', 'Etc/UTC'), 100);
});

test('a month boundary is New York’s, across the day daylight time ends', () => {
  // 2026-11-30 20:00 New York is 2026-12-01 01:00 UTC; the November bar is keyed at New York
  // midnight of 2026-11-01, still daylight time (04:00 UTC).
  const lastEvening = Date.UTC(2026, 11, 1, 1);
  const november = { time: Date.UTC(2026, 10, 1, 4), close: 110, previousClose: 105 };
  assert.equal(resolvePreviousPeriodClose(lastEvening, november, 'month', NEW_YORK), 105);
  assert.equal(resolvePreviousPeriodClose(lastEvening, november, 'month', 'Etc/UTC'), 110);
});

test('a UTC listing (crypto) dates its periods in UTC', () => {
  const mondayUtc = Date.UTC(2026, 11, 7, 0, 30);
  const weekOfDec7 = { time: Date.UTC(2026, 11, 7), close: 98_000, previousClose: 95_000 };
  assert.equal(resolvePreviousPeriodClose(mondayUtc, weekOfDec7, 'week', 'Etc/UTC'), 95_000);
  const sundayUtc = Date.UTC(2026, 11, 6, 23, 30);
  assert.equal(resolvePreviousPeriodClose(sundayUtc, weekOfDec7, 'week', 'Etc/UTC'), undefined);
  const decemberUtc = { time: Date.UTC(2026, 11, 1), close: 98_000, previousClose: 91_000 };
  assert.equal(resolvePreviousPeriodClose(Date.UTC(2026, 11, 31, 23), decemberUtc, 'month', 'Etc/UTC'), 91_000);
  assert.equal(resolvePreviousPeriodClose(Date.UTC(2027, 0, 1, 0, 30), decemberUtc, 'month', 'Etc/UTC'), 98_000);
});
