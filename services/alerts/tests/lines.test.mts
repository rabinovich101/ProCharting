import assert from 'node:assert/strict';
import test from 'node:test';

import { getChartAlertLineValueAtBar } from '../../../app/procharts/features/chart/lib/chart-alert-lines.ts';
import { BAR_HISTORY_CAP, BAR_HISTORY_PAGE, SeriesBarHistory } from '../src/bar-history.ts';
import { AlertEvaluator, lineValuesAt, type EmailAlertRow } from '../src/evaluate.ts';
import type { CandleRoute } from '../src/venues.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A stock's daily bars: weekdays only, stamped 13:30Z. */
const sessionTimes = (count: number): number[] => {
  const times: number[] = [];
  for (let day = Date.UTC(2010, 0, 4); times.length < count; day += DAY) {
    const weekday = new Date(day).getUTCDay();
    if (weekday !== 0 && weekday !== 6) times.push(day + 13.5 * HOUR);
  }
  return times;
};

const STOCK: CandleRoute = { endpoint: '/api/stocks', symbol: 'AAPL', lake: true };

/** The app's candle route over `times`: `limit` bars ending at `endTime` (inclusive). */
const candleRoute = (times: () => readonly number[], closeAt: (time: number) => number = () => 100) => {
  const requests: string[] = [];
  const fetchImpl = async (url: string) => {
    requests.push(url);
    const query = new URL(url).searchParams;
    const limit = Number(query.get('limit'));
    const endTime = query.get('endTime');
    const all = times();
    const until = endTime === null ? all : all.filter((time) => time <= Number(endTime));
    const page = until.slice(Math.max(0, until.length - limit));
    return new Response(JSON.stringify(page.map((time) => [time, 1, 2, 0, closeAt(time), 10])), {
      headers: { 'x-candle-confirmed': 'true' },
    });
  };
  return { fetchImpl, requests };
};

test('history pages back to the oldest line point, then stops', async () => {
  const times = sessionTimes(3_500);
  const { fetchImpl, requests } = candleRoute(() => times);
  const history = new SeriesBarHistory({ fetchImpl, appUrl: 'http://app', timeoutMs: 1_000 });
  assert.equal(await history.ensure('s', STOCK, '1d', times[2_000]!), true);
  const loaded = history.get('s')!;
  assert.equal(loaded.bars.length, 2_000, 'two pages of 1,000 reach bar 2,000 of 3,500... from the end');
  assert.deepEqual(loaded.bars.map((bar) => bar.time), times.slice(1_500));
  assert.equal(requests.length, 2);
  assert.match(requests[1]!, new RegExp(`endTime=${times[2_500]! - 1}`));

  // Asking for older bars pages on; past the listing it marks the history complete.
  assert.equal(await history.ensure('s', STOCK, '1d', 0), true);
  assert.equal(history.get('s')!.bars.length, 3_500);
  assert.equal(history.get('s')!.complete, true);
  assert.equal(requests.length, 4, 'the fourth page is short, so no fifth request');
  await history.ensure('s', STOCK, '1d', 0);
  assert.equal(requests.length, 4, 'a complete history asks for nothing');
});

test('history stops at its cap; a failed page keeps what loaded', async () => {
  const times = sessionTimes(BAR_HISTORY_CAP + 3 * BAR_HISTORY_PAGE);
  const { fetchImpl } = candleRoute(() => times);
  const history = new SeriesBarHistory({ fetchImpl, appUrl: 'http://app', timeoutMs: 1_000 });
  await history.ensure('s', STOCK, '1d', 0);
  assert.equal(history.get('s')!.bars.length, BAR_HISTORY_CAP);
  assert.equal(history.get('s')!.complete, true);

  let calls = 0;
  const failing = new SeriesBarHistory({
    fetchImpl: async (url) => (++calls === 1 ? fetchImpl(url) : new Response('', { status: 503 })),
    appUrl: 'http://app',
    timeoutMs: 1_000,
  });
  assert.equal(await failing.ensure('s', STOCK, '1d', 0), false);
  assert.equal(failing.get('s')!.bars.length, BAR_HISTORY_PAGE);
});

test('each pass appends the new bar; a gap drops the history so no bar goes uncounted', async () => {
  const times = sessionTimes(1_200);
  const history = new SeriesBarHistory({
    fetchImpl: candleRoute(() => times.slice(0, 1_100)).fetchImpl,
    appUrl: 'http://app',
    timeoutMs: 1_000,
  });
  await history.ensure('s', STOCK, '1d', times[500]!);
  history.advance('s', [times[1_099]!, times[1_100]!]);
  assert.equal(history.get('s')!.bars.at(-1)!.time, times[1_100]);
  history.advance('s', [times[1_100]!]);
  assert.equal(history.get('s')!.bars.length, 1_001, 'a forming bar read twice is one bar');
  history.advance('s', [times[1_150]!, times[1_151]!]);
  assert.equal(history.get('s'), undefined);
});

test('a sloped line priced on paged history equals the same line on the whole series', async () => {
  const times = sessionTimes(3_000);
  const bars = times.map((time) => ({ time }));
  const line = {
    points: [
      { time: times[700]!, price: 50 },
      { time: times[2_900]!, price: 160 },
    ] as const,
    extendStart: false,
    extendEnd: true,
  };
  const history = new SeriesBarHistory({
    fetchImpl: candleRoute(() => times).fetchImpl,
    appUrl: 'http://app',
    timeoutMs: 1_000,
  });
  await history.ensure('s', STOCK, '1d', times[700]!);
  const loaded = history.get('s')!;
  const expected = getChartAlertLineValueAtBar(line, bars, DAY, bars.length - 1);
  const actual = getChartAlertLineValueAtBar(line, loaded.bars, DAY, loaded.bars.length - 1);
  assert.ok(expected !== undefined);
  assert.ok(Math.abs(actual! - expected) < 1e-9, `${actual} vs ${expected}`);
  // 2,299 bars after the first point at 0.05 a bar, not 1,595 calendar days of it.
  assert.ok(Math.abs(expected - (50 + 2_299 * 0.05)) < 1e-9);
});

const lineAlertRow = (price: number, updatedAt: number): EmailAlertRow => ({
  id: '00000000-0000-4000-8000-000000000001',
  client_id: 'alert:line',
  definition: {
    version: 1,
    symbol: 'STOCK:AAPL',
    exchange: 'NASDAQ',
    interval: '1d',
    currency: 'USD',
    conditions: [
      {
        kind: 'comparison',
        source: { id: 'price.close', label: 'Price', kind: 'price' },
        operator: 'crossing-up',
        comparator: {
          kind: 'drawing',
          drawingId: 'horizontal-line-1',
          rail: 'base',
          label: 'Horizontal line',
          line: { points: [{ time: 0, price }], extendStart: true, extendEnd: true },
        },
      },
    ],
    trigger: 'every-time',
    expiration: 'open-ended',
    expiresAt: null,
    schedule: { kind: 'always' },
    notifications: {
      browser: false,
      inApp: true,
      sound: { enabled: false, cadence: 'once' },
      webhookUrl: null,
      email: true,
      alternativeEmail: false,
    },
    name: 'AAPL line',
    message: '{{ticker}} crossed the line',
    createdAt: updatedAt,
  },
  time_zone: 'UTC',
  paused: false,
  client_updated_at: new Date(updatedAt),
  trigger_count: '0',
  last_triggered_at: null,
});

test('the service fires a line alert when the price crosses the line between passes', async () => {
  const times = sessionTimes(1_300);
  let served = 1_200;
  let close = 99;
  const route = candleRoute(() => times.slice(0, served), () => close);
  const claims: unknown[][] = [];
  let row = lineAlertRow(100, Date.UTC(2026, 0, 1));
  const db = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes('claim_chart_alert_trigger')) {
        claims.push(params ?? []);
        return { rows: [{ event_id: 'event-1' }] };
      }
      return { rows: [row] };
    },
  };
  const evaluator = new AlertEvaluator({
    db: db as never,
    fetchImpl: route.fetchImpl,
    appUrl: 'http://app',
    maxSeriesPerCycle: 10,
    fetchTimeoutMs: 1_000,
    now: () => Date.UTC(2026, 0, 2),
  });

  assert.equal((await evaluator.runCycle()).claimed, 0, 'the first pass has no previous value');
  served += 1;
  close = 101;
  const stats = await evaluator.runCycle();
  assert.equal(stats.claimed, 1);
  assert.equal(claims[0]![2], 'Price Crossing Up Horizontal line');

  // The line moved above the price: a new version, so its first pass cannot cross.
  row = lineAlertRow(105, Date.UTC(2026, 0, 3));
  assert.equal((await evaluator.runCycle()).claimed, 0);
  close = 106;
  served += 1;
  assert.equal((await evaluator.runCycle()).claimed, 1);
});

test('without loaded bars a line has no price, so nothing crosses it', () => {
  const { conditions } = lineAlertRow(100, 1).definition as { conditions: never };
  const alert = { interval: '1d', conditions } as never;
  assert.deepEqual(lineValuesAt(alert, undefined, 1), { 'drawing:horizontal-line-1:base': undefined });
  const bars = { bars: [{ time: 1 }, { time: 2 }], complete: true };
  assert.deepEqual(lineValuesAt(alert, bars, 2), { 'drawing:horizontal-line-1:base': 100 });
  assert.deepEqual(lineValuesAt(alert, bars, 3), { 'drawing:horizontal-line-1:base': undefined }, 'not the newest bar');
});
