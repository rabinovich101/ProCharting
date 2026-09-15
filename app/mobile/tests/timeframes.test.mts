import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHART_BARS,
  CHART_INTERVALS,
  CHART_VISIBLE_BARS,
  CHART_RANGES,
  DEFAULT_INTERVAL,
  DEFAULT_RANGE,
  INTERVAL_GROUPS,
  resolveInterval,
  resolveRange,
  resolveSelection,
  selectionIntervalLabel,
  yearToDateBars,
} from '../features/chart/lib/timeframes.ts';

/** The intersection of what /api/stocks and /api/binance accept. */
const ACCEPTED = new Set(['1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h', '1d', '1w', '1M']);

test('every range and every sheet interval is accepted by both history endpoints', () => {
  assert.deepEqual(
    CHART_RANGES.map((range) => range.id),
    ['1D', '5D', '1M', '3M', 'YTD', '1Y', '5Y', 'All'],
  );
  for (const range of CHART_RANGES) assert.ok(ACCEPTED.has(range.interval), range.id);
  assert.equal(CHART_INTERVALS.length, ACCEPTED.size);
  for (const interval of CHART_INTERVALS) assert.ok(ACCEPTED.has(interval.interval), interval.id);
  assert.equal(DEFAULT_RANGE, '3M');
  assert.equal(DEFAULT_INTERVAL, '1D');
});

test('the sheet groups list each interval exactly once', () => {
  const listed = INTERVAL_GROUPS.flatMap((group) => group.ids);
  assert.deepEqual([...listed].sort(), CHART_INTERVALS.map((interval) => interval.id).sort());
  assert.equal(new Set(listed).size, listed.length);
});

test('a range asks each venue for its own bar count', () => {
  assert.deepEqual(resolveRange('1D', 'stocks'), { id: '1D', interval: '5m', limit: 78, intraday: true });
  assert.deepEqual(resolveRange('1D', 'binance'), { id: '1D', interval: '5m', limit: 288, intraday: true });
  assert.equal(resolveRange('3M', 'stocks').limit, 66);
  assert.equal(resolveRange('3M', 'binance').limit, 90);
  assert.equal(resolveRange('All', 'stocks').interval, '1M');
  for (const range of CHART_RANGES) {
    for (const venue of ['stocks', 'binance'] as const) {
      const resolved = resolveRange(range.id, venue);
      assert.ok(resolved.limit >= 2 && resolved.limit <= 1000, `${range.id} ${venue}`);
    }
  }
});

test('year to date counts calendar days for a pair and trading days for a stock', () => {
  // 1 March 2026, noon: 60 calendar days into a year that opened on a Thursday.
  const now = Date.UTC(2026, 2, 1, 12);
  assert.equal(yearToDateBars('binance', now), 60);
  // 42 weekdays, scaled by 252 trading days in 261 weekdays.
  assert.equal(yearToDateBars('stocks', now), 41);
  assert.equal(resolveRange('YTD', 'stocks', now).limit, 41);
  // New Year's Day itself still asks for two bars, so the plot can draw.
  assert.equal(yearToDateBars('binance', Date.UTC(2026, 0, 1, 1)), 2);
});

test('the Chart tab loads more than it shows, so there is history to pan into', () => {
  assert.equal(CHART_BARS, 500);
  assert.equal(CHART_VISIBLE_BARS, 150);
  assert.ok(CHART_VISIBLE_BARS < CHART_BARS && CHART_BARS <= 1000);
});

test('an interval asks for the Chart tab bar count under its endpoint name', () => {
  assert.deepEqual(resolveInterval('1H'), { id: '1H', interval: '1h', limit: CHART_BARS, intraday: true });
  assert.deepEqual(resolveInterval('1D'), { id: '1D', interval: '1d', limit: CHART_BARS, intraday: false });
  assert.equal(resolveInterval('1M').interval, '1M');
  assert.throws(() => resolveInterval('2D' as never), /Unknown chart interval/);
});

test('the toolbar names the interval whichever way the timeframe was chosen', () => {
  assert.equal(selectionIntervalLabel({ kind: 'interval', id: '4H' }), '4H');
  assert.equal(selectionIntervalLabel({ kind: 'range', id: '1M' }), '1D');
  assert.equal(selectionIntervalLabel({ kind: 'range', id: '5D' }), '30m');
  assert.equal(selectionIntervalLabel({ kind: 'range', id: 'All' }), '1M');
  assert.equal(resolveSelection({ kind: 'range', id: '1M' }, 'binance').limit, 30);
  assert.equal(resolveSelection({ kind: 'interval', id: '5m' }, 'binance').limit, CHART_BARS);
});
