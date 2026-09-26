import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BREADTH_UNIVERSES, type BreadthPeriodSession } from '../src/breadth.ts';
import {
  compareBreadthSessions,
  formatBreadthVerification,
  parseVerifyBreadthArgs,
} from '../src/verify-breadth.ts';

const DAY_MS = 86_400_000;
const FIRST_SESSION = Date.UTC(2026, 8, 21, 13, 30);

const session = (
  period: BreadthPeriodSession['period'],
  day: number,
  aboveClose = 3,
): BreadthPeriodSession => ({
  period,
  time: FIRST_SESSION + day * DAY_MS,
  counted: 5,
  aboveOpen: 2,
  aboveHigh: 4,
  aboveLow: 1,
  aboveClose,
});

test('verify-breadth defaults to every universe and the newest 300 sessions', () => {
  assert.deepEqual(parseVerifyBreadthArgs([]), {
    universes: Object.keys(BREADTH_UNIVERSES),
    sessions: 300,
  });
  assert.deepEqual(parseVerifyBreadthArgs(['--universe=us-stocks', '--sessions=20']), {
    universes: ['us-stocks'],
    sessions: 20,
  });
  assert.throws(() => parseVerifyBreadthArgs(['--universe=sp1500']), /--universe must be/);
  assert.throws(() => parseVerifyBreadthArgs(['--sessions=0']), /--sessions must be/);
  assert.throws(() => parseVerifyBreadthArgs(['--sessions=2.5']), /--sessions must be/);
  assert.throws(() => parseVerifyBreadthArgs(['--dry-run']), /Unknown or malformed option/);
  assert.throws(
    () => parseVerifyBreadthArgs(['--sessions=5', '--sessions=6']),
    /Duplicate option: --sessions/,
  );
});

test('equal stored and recomputed sessions compare clean', () => {
  const sessions = [session(5, 0), session(5, 1), session(50, 1)];
  assert.deepEqual(compareBreadthSessions(sessions, [...sessions].reverse(), null), {
    compared: 3,
    mismatches: [],
    pending: [],
  });
});

test('differences before the first unapplied change fail and later ones are pending', () => {
  const stored = [session(5, 0), session(5, 1, 4), session(50, 0), session(20, 3)];
  const recomputed = [session(5, 0), session(5, 1), session(5, 2), session(50, 0, 1)];
  const comparison = compareBreadthSessions(stored, recomputed, FIRST_SESSION + 2 * DAY_MS);

  assert.equal(comparison.compared, 5);
  assert.deepEqual(
    comparison.mismatches.map(({ period, time, stored, expected }) => ({
      period,
      day: (time - FIRST_SESSION) / DAY_MS,
      storedClose: stored?.aboveClose ?? null,
      expectedClose: expected?.aboveClose ?? null,
    })),
    [
      { period: 5, day: 1, storedClose: 4, expectedClose: 3 },
      { period: 50, day: 0, storedClose: 3, expectedClose: 1 },
    ],
  );
  // A session the worker has not written yet, and one it has yet to delete.
  assert.deepEqual(
    comparison.pending.map(({ period, stored, expected }) => ({
      period,
      stored: stored !== null,
      expected: expected !== null,
    })),
    [
      { period: 5, stored: false, expected: true },
      { period: 20, stored: true, expected: false },
    ],
  );
});

test('the report names each mismatch and says when the worker is behind', () => {
  const lines = formatBreadthVerification('djia', {
    universe: 'djia',
    memberCount: 30,
    fromTime: FIRST_SESSION,
    pendingFrom: FIRST_SESSION + DAY_MS,
    comparison: compareBreadthSessions([session(5, 0, 4)], [session(5, 0)], FIRST_SESSION + DAY_MS),
  });
  assert.deepEqual(lines, [
    '[verify-breadth] djia: 30 members, 1 period sessions from 2026-09-21T13:30:00.000Z ' +
      'compared; 1 mismatched, 0 pending (the worker has changes to apply from ' +
      '2026-09-22T13:30:00.000Z).',
    '[verify-breadth] djia period 5 at 2026-09-21T13:30:00.000Z: stored 5 counted, above ' +
      'open/high/low/close 2/4/1/4; recomputed 5 counted, above open/high/low/close 2/4/1/3.',
  ]);
  assert.deepEqual(formatBreadthVerification('us-stocks', null), [
    '[verify-breadth] us-stocks: not built.',
  ]);
});
