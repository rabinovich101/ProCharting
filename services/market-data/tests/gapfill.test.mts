import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  calendarPadForInterval,
  getLakeCandles,
  paddedWindowStart,
  planGapFill,
  type GapRequest,
} from '../src/gapfill.ts';
import type { Db } from '../src/db.ts';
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

test('gap-fill isolates provider evidence and caches disjoint fallback bars without widening the anchor', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalWarn = console.warn;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const now = Date.UTC(2026, 7, 7, 15);
  const start = now - HOUR;
  const candleTime = now - 30 * 60 * 1000;
  const invalidCandleTime = now - 20 * 60 * 1000;
  const cached: Array<{
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }> = [];
  const anchor = { oldest: now - 10 * DAY, newest: now - 9 * DAY };
  const originalAnchor = { ...anchor };
  const providerChecks: string[] = [];
  const providerLogs: string[] = [];
  const warnings: string[] = [];

  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  Date.now = () => now;
  console.warn = (...values: unknown[]) => warnings.push(values.map(String).join(' '));
  globalThis.fetch = (async (input) => {
    if (String(input).includes('data.alpaca.markets')) {
      return new Response(JSON.stringify({ message: 'temporary Alpaca rejection' }), {
        status: 403,
      });
    }
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              timestamp: [candleTime / 1000, invalidCandleTime / 1000],
              indicators: {
                quote: [
                  {
                    open: [100, 100],
                    high: [102, 100],
                    low: [99, 99],
                    close: [101, 101],
                    volume: [1_000, 1_000],
                  },
                ],
              },
            },
          ],
          error: null,
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const db = {
    query: async (text: string, values: unknown[] = []) => {
      if (text.includes('from public.market_candles')) {
        return { rowCount: cached.length, rows: [...cached] };
      }
      if (text.includes('from public.market_fetch_windows')) {
        const provider = String(values[3]);
        providerChecks.push(provider);
        return { rowCount: provider === 'yahoo' ? 1 : 0, rows: [] };
      }
      if (text.includes('insert into public.market_candles')) {
        const times = values[3] as number[];
        const opens = values[4] as number[];
        const highs = values[5] as number[];
        const lows = values[6] as number[];
        const closes = values[7] as number[];
        const volumes = values[8] as number[];
        cached.push(
          ...times.map((time, index) => ({
            time,
            open: opens[index]!,
            high: highs[index]!,
            low: lows[index]!,
            close: closes[index]!,
            volume: volumes[index]!,
          })),
        );
        return { rowCount: times.length, rows: [] };
      }
      if (text.includes('insert into public.market_ingestion_state')) {
        const [, , , oldestTime, newestTime, coverageStart, coverageEnd, adjacencyMs] = values as [
          string,
          string,
          string,
          number,
          number,
          number,
          number,
          number,
        ];
        const connected =
          coverageStart <= anchor.newest + adjacencyMs &&
          coverageEnd >= anchor.oldest - adjacencyMs;
        if (connected) {
          anchor.oldest = Math.min(anchor.oldest, oldestTime);
          anchor.newest = Math.max(anchor.newest, newestTime);
        }
        return { rowCount: connected ? 1 : 0, rows: connected ? [{ '?column?': 1 }] : [] };
      }
      if (text.includes('insert into public.market_fetch_windows')) {
        providerLogs.push(String(values[3]));
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`Unexpected query in gap-fill test: ${text}`);
    },
  } as unknown as Db;

  try {
    const result = await getLakeCandles(db, {
      venue: 'stocks',
      symbol: 'AAPL',
      interval: '1m',
      limit: 100,
      start,
      end: now,
    });

    assert.equal(result.source, 'upstream');
    assert.deepEqual(
      result.candles.map((candle) => candle.time),
      [candleTime],
    );
    assert.deepEqual(
      providerChecks,
      ['alpaca'],
      'Yahoo evidence cannot suppress an Alpaca attempt',
    );
    assert.deepEqual(providerLogs, ['yahoo'], 'the fallback records the provider actually used');
    assert.deepEqual(anchor, originalAnchor, 'disjoint certified coverage cannot widen the anchor');
    assert.equal(cached.length, 1, 'the valid candle remains available in raw storage');
    assert.equal(warnings.length, 1);
    for (const field of [
      'venue=stocks',
      'symbol=AAPL',
      'interval=1m',
      `time=${invalidCandleTime}`,
      'provider=yahoo',
      'reason=high must be greater than or equal',
    ]) {
      assert.match(warnings[0]!, new RegExp(field));
    }
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    console.warn = originalWarn;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});
