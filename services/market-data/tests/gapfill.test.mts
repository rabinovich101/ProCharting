import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  calendarPadForInterval,
  paddedWindowStart,
  planGapFill,
  type GapRequest,
} from '../src/gapfill.ts';
import { INTERVAL_MS } from '../src/intervals.ts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const STALE_CAP = 4 * HOUR;

const request = (overrides: Partial<GapRequest>): GapRequest => ({
  interval: '1h',
  limit: 100,
  end: 1_800_000_000_000,
  ...overrides,
});

test('empty cache in latest mode fetches the padded window', () => {
  const req = request({});
  const fetches = planGapFill({ count: 0, minTime: null, maxTime: null }, req, STALE_CAP);
  assert.equal(fetches.length, 1);
  assert.deepEqual(fetches[0], { start: paddedWindowStart(req), end: req.end });
});

test('empty cache in explicit-range mode fetches exactly that range', () => {
  const req = request({ start: 1_799_000_000_000 });
  const fetches = planGapFill({ count: 0, minTime: null, maxTime: null }, req, STALE_CAP);
  assert.deepEqual(fetches, [{ start: req.start, end: req.end }]);
});

test('full fresh cache needs no upstream fetch', () => {
  const req = request({});
  const bounds = {
    count: 100,
    minTime: req.end - 120 * HOUR,
    maxTime: req.end - 30 * 60 * 1000, // 30 minutes old: fresh for 1h bars
  };
  assert.deepEqual(planGapFill(bounds, req, STALE_CAP), []);
});

test('stale tail refetches from the cached maximum', () => {
  const req = request({ interval: '1d' });
  const maxTime = req.end - 2 * DAY; // stale: older than min(1d, 4h cap)
  const bounds = { count: 100, minTime: req.end - 120 * DAY, maxTime };
  const fetches = planGapFill(bounds, req, STALE_CAP);
  assert.deepEqual(fetches, [{ start: maxTime + 1, end: req.end }]);
});

test('short head in latest mode fetches the missing older bars', () => {
  const req = request({ interval: '1d', limit: 100 });
  const minTime = req.end - 40 * DAY; // only 41 daily bars cached, 100 wanted
  const bounds = { count: 41, minTime, maxTime: req.end - 30 * 60 * 1000 };
  const fetches = planGapFill(bounds, req, STALE_CAP);
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0]!.end, minTime - 1);
  assert.ok(fetches[0]!.start < minTime);
  assert.ok(fetches[0]!.start >= paddedWindowStart(req));
});

test('explicit range with a head gap fetches from the requested start', () => {
  const req = request({ interval: '1h', start: 1_799_000_000_000 });
  const minTime = req.start! + 50 * HOUR;
  const bounds = { count: 50, minTime, maxTime: req.end - 10 * 60 * 1000 };
  const fetches = planGapFill(bounds, req, STALE_CAP);
  assert.deepEqual(fetches, [{ start: req.start, end: minTime - 1 }]);
});

test('explicit range fully covered at the head fetches nothing', () => {
  const req = request({ interval: '1h', start: 1_799_000_000_000 });
  const bounds = {
    count: 200,
    minTime: req.start, // already at the requested start
    maxTime: req.end - 10 * 60 * 1000,
  };
  assert.deepEqual(planGapFill(bounds, req, STALE_CAP), []);
});

test('daily pad of 1.6x sizes the head window', () => {
  assert.equal(calendarPadForInterval('1d'), 1.6);
  assert.equal(calendarPadForInterval('1w'), 1.1);
  assert.equal(calendarPadForInterval('1M'), 1.05);
  assert.equal(calendarPadForInterval('15m'), 6);
  const req = request({ interval: '1d', limit: 1000 });
  assert.equal(paddedWindowStart(req), req.end - Math.ceil(1000 * INTERVAL_MS['1d'] * 1.6));
});

test('never produces inverted ranges', () => {
  const req = request({ interval: '1h', start: 1_799_999_999_999 });
  const bounds = { count: 1, minTime: req.start! - 10 * HOUR, maxTime: req.end + HOUR };
  assert.deepEqual(planGapFill(bounds, req, STALE_CAP), []);
});
