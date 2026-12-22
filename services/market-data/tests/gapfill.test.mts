import assert from 'node:assert/strict';
import { test } from 'node:test';

import { config } from '../src/config.ts';
import {
  calendarPadForInterval,
  getLakeCandles,
  paddedWindowStart,
  planGapFill,
  tailCorrectionStart,
  type GapRequest,
} from '../src/gapfill.ts';
import type { Db } from '../src/db.ts';
import { INTERVAL_MS } from '../src/intervals.ts';
import { ALPACA_SIP_DELAY_MS } from '../src/upstream/stocks.ts';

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
  assert.deepEqual(fetches, [{ start: maxTime, end: req.end }]);
});

test('a page the series continues past fetches only the keys after its newest row', () => {
  const req = request({ interval: '1d' });
  const maxTime = req.end - 3 * DAY + 1; // Friday's open; the page ends 1 ms before Monday's.
  const bounds = { count: 100, minTime: req.end - 160 * DAY, maxTime };

  assert.deepEqual(planGapFill(bounds, req, STALE_CAP, true), [
    { start: maxTime + 1, end: req.end },
  ]);
});

test('a live tail refresh restates the cached maximum whatever follows it', () => {
  const req = request({ interval: '1d', refreshTail: true });
  const maxTime = req.end - 30 * 60 * 1000;
  const bounds = { count: 100, minTime: req.end - 120 * DAY, maxTime };

  assert.deepEqual(planGapFill(bounds, req, STALE_CAP, true), [
    { start: tailCorrectionStart('1d', maxTime), end: req.end, refreshTail: true },
  ]);
});

test('live tail refresh includes the cached maximum before it becomes interval-stale', () => {
  const req = request({ interval: '1d', refreshTail: true });
  const maxTime = req.end - 30 * 60 * 1000;
  const bounds = { count: 100, minTime: req.end - 120 * DAY, maxTime };

  assert.deepEqual(planGapFill(bounds, req, STALE_CAP), [
    { start: tailCorrectionStart('1d', maxTime), end: req.end, refreshTail: true },
  ]);
});

test('one-minute live correction reaches far enough back for delayed SIP bars', () => {
  const maxTime = Date.parse('2026-08-21T20:00:00Z');
  const requiredLookback = ALPACA_SIP_DELAY_MS + INTERVAL_MS['1m'] + config.tailRefreshBucketMs;

  assert.ok(maxTime - tailCorrectionStart('1m', maxTime) >= requiredLookback);
});

test('live-tail upstream work is bounded below the ten-second refresh cadence', () => {
  assert.ok(config.liveTailFetchTimeoutMs <= 8_000);
});

test('lake reads filter an unbounded Yahoo artifact tail without hiding an on-phase flat candle', async () => {
  const realRows = [
    {
      time: Date.parse('2026-08-27T16:00:00Z'),
      open: 160,
      high: 160,
      low: 160,
      close: 160,
      volume: 0,
      sourceProvider: 'yahoo',
    },
    {
      time: Date.parse('2026-08-27T16:30:00Z'),
      open: 160,
      high: 162,
      low: 159,
      close: 161,
      volume: 10,
      sourceProvider: 'yahoo',
    },
    {
      time: Date.parse('2026-08-27T17:00:00Z'),
      open: 161,
      high: 163,
      low: 160,
      close: 162,
      volume: 20,
      sourceProvider: 'yahoo',
    },
    {
      time: Date.parse('2026-08-27T17:10:07Z'),
      open: 162,
      high: 162,
      low: 162,
      close: 162,
      volume: 0,
      sourceProvider: 'external',
    },
  ] as const;
  const artifactStart = Date.parse('2026-08-27T17:20:00Z');
  const artifacts = Array.from({ length: 25_001 }, (_, index) => ({
    time: artifactStart + index + 1,
    open: 161.05,
    high: 161.05,
    low: 161.05,
    close: 161.05,
    volume: 0,
    sourceProvider: 'yahoo',
  }));
  const legitimateOnPhaseFlatCandle = {
    time: Date.parse('2026-08-27T17:30:00Z'),
    open: 161.05,
    high: 161.05,
    low: 161.05,
    close: 161.05,
    volume: 0,
    sourceProvider: 'legacy',
  } as const;
  const clusteredOffPhaseArtifact = {
    ...legitimateOnPhaseFlatCandle,
    time: legitimateOnPhaseFlatCandle.time + 1,
  };
  const stored = [
    ...realRows,
    ...artifacts,
    legitimateOnPhaseFlatCandle,
    clusteredOffPhaseArtifact,
  ];
  const referencePhases = new Set(
    stored
      .filter(
        (row) =>
          row.sourceProvider !== 'external' &&
          !(
            row.volume === 0 &&
            row.open === row.high &&
            row.open === row.low &&
            row.open === row.close
          ),
      )
      .map((row) => row.time % INTERVAL_MS['30m']),
  );
  const end = clusteredOffPhaseArtifact.time;
  const calls: string[] = [];

  const db = {
    query: async (text: string, values: unknown[] = []) => {
      calls.push(text);
      assert.match(text, /candle\.source_provider in \('yahoo', 'legacy'\)/);
      assert.match(text, /reference\.source_provider in \('yahoo', 'legacy'\)/);
      assert.doesNotMatch(text, /from public\.market_candles as sibling/);
      assert.match(
        text,
        /mod\(reference\.time, 1800000\) =\s*mod\(candle\.time, 1800000\)[\s\S]*?order by candle\.time desc[\s\S]*?limit \$[56]/,
      );

      const start = values.length === 6 ? Number(values[3]) : Number.NEGATIVE_INFINITY;
      const queryEnd = Number(values[values.length === 6 ? 4 : 3]);
      const limit = Number(values[values.length === 6 ? 5 : 4]);
      const selected = stored
        .filter((row) => row.time >= start && row.time <= queryEnd)
        .filter((row) => {
          const flatZero =
            row.volume === 0 &&
            row.open === row.high &&
            row.open === row.low &&
            row.open === row.close;
          if (row.sourceProvider === 'external' || !flatZero) return true;
          return referencePhases.size === 0 || referencePhases.has(row.time % INTERVAL_MS['30m']);
        })
        .slice(-limit)
        .map(({ sourceProvider: _sourceProvider, ...row }) => row);
      const rows = values.length === 6 ? selected : selected.reverse();
      return { rowCount: rows.length, rows };
    },
  } as unknown as Db;

  const latest = await getLakeCandles(db, {
    venue: 'stocks',
    symbol: 'SKHY',
    interval: '30m',
    limit: 5,
    end,
  });
  const ranged = await getLakeCandles(db, {
    venue: 'stocks',
    symbol: 'SKHY',
    interval: '30m',
    limit: 5,
    start: realRows[0].time,
    end,
  });
  const expected = [...realRows, legitimateOnPhaseFlatCandle].map(
    ({ sourceProvider: _sourceProvider, ...row }) => row,
  );

  assert.deepEqual(latest.candles, expected);
  assert.deepEqual(ranged.candles, expected);
  assert.equal(latest.source, 'db');
  assert.equal(ranged.source, 'db');
  assert.equal(calls.length, 2);
});

test('legacy hourly reads preserve every proven phase for a split-session exchange', async () => {
  const stored = [
    {
      time: Date.parse('2026-08-27T00:00:00Z'),
      open: 100,
      high: 102,
      low: 99,
      close: 101,
      volume: 20,
      sourceProvider: 'yahoo',
    },
    {
      time: Date.parse('2026-08-27T01:00:00Z'),
      open: 101,
      high: 101,
      low: 101,
      close: 101,
      volume: 0,
      sourceProvider: 'yahoo',
    },
    {
      time: Date.parse('2026-08-27T03:30:00Z'),
      open: 101,
      high: 104,
      low: 100,
      close: 103,
      volume: 30,
      sourceProvider: 'yahoo',
    },
    {
      time: Date.parse('2026-08-27T04:30:00Z'),
      open: 103,
      high: 103,
      low: 103,
      close: 103,
      volume: 0,
      sourceProvider: 'legacy',
    },
    {
      time: Date.parse('2026-08-27T04:30:01Z'),
      open: 103,
      high: 103,
      low: 103,
      close: 103,
      volume: 0,
      sourceProvider: 'yahoo',
    },
  ] as const;
  const referencePhases = new Set([0, 30 * 60_000]);
  const db = {
    query: async (text: string, values: unknown[] = []) => {
      assert.match(text, /mod\(reference\.time, 3600000\) =\s*mod\(candle\.time, 3600000\)/);
      const end = Number(values[3]);
      const limit = Number(values[4]);
      const rows = stored
        .filter((row) => row.time <= end)
        .filter((row) => {
          const flatZero =
            row.volume === 0 &&
            row.open === row.high &&
            row.open === row.low &&
            row.open === row.close;
          return !flatZero || referencePhases.has(row.time % INTERVAL_MS['1h']);
        })
        .slice(-limit)
        .reverse()
        .map(({ sourceProvider: _sourceProvider, ...row }) => row);
      return { rowCount: rows.length, rows };
    },
  } as unknown as Db;

  const result = await getLakeCandles(db, {
    venue: 'stocks',
    symbol: '7203.T',
    interval: '1h',
    limit: 4,
    end: stored.at(-1)!.time,
  });
  const expected = stored.slice(0, -1).map(({ sourceProvider: _sourceProvider, ...row }) => row);

  assert.deepEqual(result.candles, expected);
  assert.equal(result.source, 'db');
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

test('explicit range stops filling the head once the requested limit is cached', () => {
  const req = request({ interval: '1h', limit: 50, start: 1_799_000_000_000 });
  const bounds = {
    count: req.limit,
    minTime: req.start! + 50 * HOUR,
    maxTime: req.end - 10 * 60 * 1000,
  };
  assert.deepEqual(planGapFill(bounds, req, STALE_CAP), []);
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

test('pre-listing Yahoo history is an exhausted empty page instead of an upstream failure', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const alpacaKeys = [
    'ALPACA_API_KEY',
    'ALPACA_API_KEY_ID',
    'ALPACA_SECRET_KEY',
    'ALPACA_API_SECRET_KEY',
  ] as const;
  const originalAlpacaValues = new Map(alpacaKeys.map((key) => [key, process.env[key]] as const));
  for (const key of alpacaKeys) delete process.env[key];

  const now = Date.UTC(2026, 7, 28, 12);
  const firstTradeTime = Date.UTC(2026, 6, 10, 13, 30);
  const end = firstTradeTime - 1;
  let yahooRequests = 0;
  let fetchWindowLogs = 0;
  Date.now = () => now;
  globalThis.fetch = (async (input) => {
    assert.match(String(input), /query2\.finance\.yahoo\.com\/v8\/finance\/chart\/SKHY/);
    yahooRequests += 1;
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: { firstTradeDate: Math.floor(firstTradeTime / 1000) },
              indicators: { quote: [{}] },
            },
          ],
          error: null,
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const db = {
    query: async (text: string) => {
      if (text.includes('from public.market_candles')) {
        return { rowCount: 0, rows: [] };
      }
      if (text.includes('from public.market_fetch_windows')) {
        return { rowCount: 0, rows: [] };
      }
      if (text.includes('insert into public.market_fetch_windows')) {
        fetchWindowLogs += 1;
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`Unexpected query in exhausted-history test: ${text}`);
    },
  } as unknown as Db;

  try {
    const result = await getLakeCandles(db, {
      venue: 'stocks',
      symbol: 'SKHY',
      interval: '30m',
      limit: 1_000,
      end,
    });

    assert.deepEqual(result, {
      candles: [],
      source: 'db',
      refresh: 'not-requested',
    });
    assert.equal(yahooRequests, 1);
    assert.equal(fetchWindowLogs, 1, 'empty coverage is cached to avoid repeated provider calls');
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    for (const [key, value] of originalAlpacaValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

type StoredCandle = [
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
];

/**
 * Runs one `1d` history page read of SUPN against an in-memory series and a Yahoo answer. Without
 * `sip` the lake has no Alpaca credentials; with it Alpaca serves those daily bars for any window,
 * `start` ignored, so the lake's own filters are what keep a session out. Returns the page, the
 * keys the read wrote and the `start` of each Alpaca bars request.
 */
const readSupnHistoryPage = async (
  stored: readonly StoredCandle[],
  provider: readonly StoredCandle[],
  end: number,
  sip?: readonly StoredCandle[],
): Promise<{ candles: StoredCandle[]; writtenTimes: number[]; sipRequestStarts: number[] }> => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const alpacaKeys = [
    'ALPACA_API_KEY',
    'ALPACA_API_KEY_ID',
    'ALPACA_SECRET_KEY',
    'ALPACA_API_SECRET_KEY',
  ] as const;
  const originalAlpacaValues = new Map(alpacaKeys.map((key) => [key, process.env[key]] as const));
  for (const key of alpacaKeys) delete process.env[key];
  if (sip) {
    process.env.ALPACA_API_KEY = 'test-key';
    process.env.ALPACA_SECRET_KEY = 'test-secret';
  }

  const series = new Map(stored.map((candle) => [candle[0], candle]));
  const writtenTimes: number[] = [];
  const sipRequestStarts: number[] = [];
  Date.now = () => Date.UTC(2026, 11, 21, 19);
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    if (sip && url.hostname === 'api.alpaca.markets') {
      // Every December session here opens at 09:30 New York, 14:30 UTC.
      return new Response(
        JSON.stringify(
          sip.map(([time]) => ({
            date: new Date(time).toISOString().slice(0, 10),
            open: '09:30',
            close: '16:00',
          })),
        ),
        { status: 200 },
      );
    }
    if (sip && url.hostname === 'data.alpaca.markets') {
      sipRequestStarts.push(Date.parse(url.searchParams.get('start') ?? ''));
      return new Response(
        JSON.stringify({
          // Alpaca keys a daily bar at New York midnight.
          bars: sip.map(([time, o, h, l, c, v]) => ({
            t: new Date(time - 9.5 * HOUR).toISOString(),
            o,
            h,
            l,
            c,
            v,
          })),
          next_page_token: null,
        }),
        { status: 200 },
      );
    }
    assert.match(String(input), /query2\.finance\.yahoo\.com\/v8\/finance\/chart\/SUPN/);
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              timestamp: provider.map((candle) => candle[0] / 1000),
              indicators: {
                quote: [
                  {
                    open: provider.map((candle) => candle[1]),
                    high: provider.map((candle) => candle[2]),
                    low: provider.map((candle) => candle[3]),
                    close: provider.map((candle) => candle[4]),
                    volume: provider.map((candle) => candle[5]),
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

  const toRow = ([time, open, high, low, close, volume]: StoredCandle) => ({
    time,
    open,
    high,
    low,
    close,
    volume,
  });
  const db = {
    query: async (text: string, values: unknown[] = []) => {
      if (text.includes('from public.market_candles')) {
        const bound = Number(values[3]);
        const times = [...series.keys()].sort((left, right) => left - right);
        if (text.includes('candle.time > ')) {
          const later = times.filter((time) => time > bound).slice(0, 1);
          return { rowCount: later.length, rows: later.map(() => ({ '?column?': 1 })) };
        }
        const page = times
          .filter((time) => time <= bound)
          .reverse()
          .slice(0, Number(values[4]));
        return { rowCount: page.length, rows: page.map((time) => toRow(series.get(time)!)) };
      }
      if (text.includes('from public.market_fetch_windows')) return { rowCount: 0, rows: [] };
      if (text.includes('insert into public.market_candles')) {
        const [times, opens, highs, lows, closes, volumes] = values.slice(3) as number[][];
        times!.forEach((time, index) => {
          writtenTimes.push(time);
          series.set(time, [
            time,
            opens![index]!,
            highs![index]!,
            lows![index]!,
            closes![index]!,
            volumes![index]!,
          ]);
        });
        return { rowCount: times!.length, rows: [] };
      }
      if (text.includes('insert into public.market_ingestion_state')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('insert into public.market_fetch_windows')) {
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`Unexpected query in history-page test: ${text}`);
    },
  } as unknown as Db;

  try {
    const result = await getLakeCandles(db, {
      venue: 'stocks',
      symbol: 'SUPN',
      interval: '1d',
      limit: 2,
      end,
    });
    return {
      candles: result.candles.map(
        ({ time, open, high, low, close, volume }): StoredCandle => [
          time,
          open,
          high,
          low,
          close,
          volume,
        ],
      ),
      writtenTimes,
      sipRequestStarts,
    };
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    for (const [key, value] of originalAlpacaValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

// SUPN's sessions of 2024-12-18 to 2024-12-23, keyed at the 09:30 New York open. The ticker passed
// from Supernus Pharmaceuticals to Indivior ("Supernus, Inc.") on 2026-10-27, and the providers
// have served Indivior's history under it since.
const SUPN_DEC_18 = Date.UTC(2024, 11, 18, 14, 30);
const SUPN_DEC_19 = Date.UTC(2024, 11, 19, 14, 30);
const SUPN_DEC_20 = Date.UTC(2024, 11, 20, 14, 30);
const SUPN_DEC_23 = Date.UTC(2024, 11, 23, 14, 30);
// Production's stored rows on 2026-12-21: the previous company's.
const SUPERNUS_PHARMACEUTICALS: StoredCandle[] = [
  [SUPN_DEC_18, 36.24, 36.79, 35.18, 35.46, 321_312],
  [SUPN_DEC_19, 35.5, 35.79, 35, 35.77, 273_466],
];
// Yahoo's rows for the same sessions on 2026-12-21, rounded from its float32 values: Indivior's.
const INDIVIOR: StoredCandle[] = [
  [SUPN_DEC_18, 12.02, 12.15, 11.5, 11.51, 1_233_300],
  [SUPN_DEC_19, 11.52, 11.605, 11.281, 11.54, 1_623_200],
  [SUPN_DEC_20, 11.31, 11.78, 11.285, 11.66, 1_655_300],
  [SUPN_DEC_23, 11.8, 11.92, 11.75, 11.9, 1_905_700],
];

test('a history page keeps its newest stored session when the provider serves another price basis', async () => {
  // The chart's page ends 1 ms before the first bar it already holds, so the series continues.
  const page = await readSupnHistoryPage(
    [...SUPERNUS_PHARMACEUTICALS, INDIVIOR[2]!],
    INDIVIOR.slice(1, 3),
    SUPN_DEC_20 - 1,
  );

  assert.deepEqual(page.writtenTimes, [], 'one provider session must not replace a stored one');
  assert.deepEqual(page.candles, SUPERNUS_PHARMACEUTICALS);
});

test('a history page keeps its newest stored session when SIP serves another price basis', async () => {
  // Production's case: both the stored row and the provider's are SIP rows, so rank allows the
  // write. Indivior's 2024-12-19 and 2024-12-20 as TradingView shows them.
  const page = await readSupnHistoryPage(
    [...SUPERNUS_PHARMACEUTICALS, INDIVIOR[2]!],
    INDIVIOR.slice(1, 3),
    SUPN_DEC_20 - 1,
    [
      [SUPN_DEC_19, 11.52, 11.605, 11.2809, 11.54, 1_623_209],
      [SUPN_DEC_20, 11.31, 11.7797, 11.285, 11.66, 1_655_300],
    ],
  );

  assert.deepEqual(page.writtenTimes, [], 'one SIP session must not replace a stored one');
  assert.deepEqual(page.candles, SUPERNUS_PHARMACEUTICALS);
  // Asked from after the stored session's bar, keyed at New York midnight.
  assert.deepEqual(page.sipRequestStarts, [SUPN_DEC_19 - 9.5 * HOUR + 1]);
});

test('a history page still stores a session the lake lacks after its newest row', async () => {
  const page = await readSupnHistoryPage(
    [INDIVIOR[0]!, INDIVIOR[1]!, INDIVIOR[3]!],
    INDIVIOR.slice(1),
    SUPN_DEC_23 - 1,
  );

  assert.deepEqual(page.writtenTimes, [SUPN_DEC_20]);
  assert.deepEqual(page.candles, [INDIVIOR[1], INDIVIOR[2]]);
});

test('a stale series tail is still restated from its stored maximum', async () => {
  // Nothing is stored after the page: its newest row may be an unfinished session.
  const page = await readSupnHistoryPage(
    INDIVIOR.slice(0, 2),
    INDIVIOR.slice(1, 3),
    SUPN_DEC_20 - 1,
  );

  assert.deepEqual(page.writtenTimes, [SUPN_DEC_19]);
  assert.deepEqual(page.candles, INDIVIOR.slice(0, 2));
});

test('gap-fill isolates provider evidence and caches disjoint fallback bars without widening the anchor', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalWarn = console.warn;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const now = Date.UTC(2026, 7, 7, 15);
  const end = now - 30 * 60 * 1000;
  const start = now - HOUR;
  const candleTime = now - 30 * 60 * 1000;
  const invalidCandleTime = now - 40 * 60 * 1000;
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
      end,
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

test('live daily refresh persists and serves a provider revision at the cached timestamp', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const now = Date.UTC(2026, 7, 21, 20, 1);
  const candleTime = Date.UTC(2026, 7, 21, 13, 30);
  const cached = [
    { time: candleTime, open: 597, high: 595, low: 515, close: 540, volume: 300_000 },
  ];
  const fetchEvidence: Array<{ provider: string; start: number; end: number }> = [];

  Date.now = () => now;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              timestamp: [candleTime / 1000],
              indicators: {
                quote: [
                  {
                    open: [597],
                    high: [597],
                    low: [515],
                    close: [559],
                    volume: [448_400],
                  },
                ],
              },
            },
          ],
          error: null,
        },
      }),
      { status: 200 },
    )) as typeof fetch;

  const db = {
    query: async (text: string, values: unknown[] = []) => {
      if (text.includes('from public.market_candles')) {
        return { rowCount: cached.length, rows: [...cached].reverse() };
      }
      if (text.includes('from public.market_fetch_windows')) {
        return { rowCount: 0, rows: [] };
      }
      if (text.includes('insert into public.market_candles')) {
        const [times, opens, highs, lows, closes, volumes] = values.slice(3) as number[][];
        times!.forEach((time, index) => {
          const replacement = {
            time,
            open: opens![index]!,
            high: highs![index]!,
            low: lows![index]!,
            close: closes![index]!,
            volume: volumes![index]!,
          };
          const existing = cached.findIndex((candle) => candle.time === time);
          if (existing === -1) cached.push(replacement);
          else cached[existing] = replacement;
        });
        return { rowCount: times!.length, rows: [] };
      }
      if (text.includes('insert into public.market_ingestion_state')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('update public.market_fetch_windows') && text.includes('set bars = $9')) {
        fetchEvidence.push({
          provider: String(values[3]),
          start: Number(values[4]),
          end: Number(values[5]),
        });
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('insert into public.market_fetch_windows')) {
        if (text.includes('claim_token')) {
          return { rowCount: 1, rows: [{ '?column?': 1 }] };
        }
        fetchEvidence.push({
          provider: String(values[3]),
          start: Number(values[4]),
          end: Number(values[5]),
        });
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`Unexpected query in live-tail test: ${text}`);
    },
  } as unknown as Db;

  try {
    const result = await getLakeCandles(db, {
      venue: 'stocks',
      symbol: 'UI',
      interval: '1d',
      limit: 1,
      end: now,
      refreshTail: true,
    });

    assert.equal(result.source, 'mixed');
    assert.deepEqual(result.candles, [
      { time: candleTime, open: 597, high: 597, low: 515, close: 559, volume: 448_400 },
    ]);
    assert.equal(
      cached.length,
      1,
      'the provider revision replaces rather than duplicates the tail',
    );
    assert.deepEqual(fetchEvidence, [
      {
        provider: 'yahoo',
        start: 0,
        end: 0,
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('a populated live series keeps one stable claim after its cached maximum advances', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const alpacaEnvironment = {
    key: process.env.ALPACA_API_KEY,
    keyId: process.env.ALPACA_API_KEY_ID,
    secret: process.env.ALPACA_SECRET_KEY,
    secretKey: process.env.ALPACA_API_SECRET_KEY,
  };
  const now = Date.parse('2026-08-21T20:01:00Z');
  const priorTime = Date.parse('2026-08-20T13:30:00Z');
  const latestTime = Date.parse('2026-08-21T13:30:00Z');
  const cached = [{ time: priorTime, open: 580, high: 590, low: 575, close: 588, volume: 200_000 }];
  const claimedBucketByWindow = new Map<string, number>();
  const claimAttempts: Array<{ start: number; end: number }> = [];
  let upstreamRequests = 0;

  delete process.env.ALPACA_API_KEY;
  delete process.env.ALPACA_API_KEY_ID;
  delete process.env.ALPACA_SECRET_KEY;
  delete process.env.ALPACA_API_SECRET_KEY;
  Date.now = () => now;
  globalThis.fetch = (async () => {
    upstreamRequests += 1;
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              timestamp: [priorTime / 1000, latestTime / 1000],
              indicators: {
                quote: [
                  {
                    open: [580, 597],
                    high: [590, 597],
                    low: [575, 515],
                    close: [588, 559],
                    volume: [200_000, 448_400],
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
        const end = Number(values[3]);
        const limit = Number(values[4]);
        const rows = cached
          .filter((candle) => candle.time <= end)
          .sort((left, right) => right.time - left.time)
          .slice(0, limit);
        return { rowCount: rows.length, rows };
      }
      if (
        text.includes('insert into public.market_fetch_windows') &&
        text.includes('claim_token')
      ) {
        const start = Number(values[4]);
        const end = Number(values[5]);
        const bucket = Number(values[7]);
        claimAttempts.push({ start, end });
        const key = `${start}:${end}`;
        const claimedBucket = claimedBucketByWindow.get(key);
        if (claimedBucket !== undefined && claimedBucket >= bucket) {
          return { rowCount: 0, rows: [] };
        }
        claimedBucketByWindow.set(key, bucket);
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('insert into public.market_candles')) {
        const [times, opens, highs, lows, closes, volumes] = values.slice(3) as number[][];
        times!.forEach((time, index) => {
          const replacement = {
            time,
            open: opens![index]!,
            high: highs![index]!,
            low: lows![index]!,
            close: closes![index]!,
            volume: volumes![index]!,
          };
          const existing = cached.findIndex((candle) => candle.time === time);
          if (existing === -1) cached.push(replacement);
          else cached[existing] = replacement;
        });
        return { rowCount: times!.length, rows: [] };
      }
      if (text.includes('insert into public.market_ingestion_state')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('update public.market_fetch_windows') && text.includes('set bars = $9')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('from public.market_fetch_windows') && text.includes('bars > 0')) {
        // The shared receipt: the claim holder completed this bucket with bars, so the
        // losing request's deferral is vouched for and stays `deferred`.
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (
        text.includes('from public.market_fetch_windows') &&
        text.includes('claim_expires_at >')
      ) {
        // The first request already completed this bucket: nothing is in flight to wait for.
        return { rowCount: 0, rows: [] };
      }
      throw new Error(`Unexpected query in stable-tail-claim test: ${text}`);
    },
  } as unknown as Db;

  try {
    const liveRequest = {
      venue: 'stocks' as const,
      symbol: 'UI',
      interval: '1d' as const,
      limit: 1,
      end: now,
      refreshTail: true,
    };
    await getLakeCandles(db, liveRequest);
    assert.equal(cached.at(-1)?.time, latestTime, 'the first refresh advances the cached maximum');
    await getLakeCandles(db, liveRequest);

    assert.equal(upstreamRequests, 1, 'the same live bucket admits only one upstream operation');
    assert.deepEqual(claimAttempts, [
      { start: 0, end: 0 },
      { start: 0, end: 0 },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (alpacaEnvironment.key === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = alpacaEnvironment.key;
    if (alpacaEnvironment.keyId === undefined) delete process.env.ALPACA_API_KEY_ID;
    else process.env.ALPACA_API_KEY_ID = alpacaEnvironment.keyId;
    if (alpacaEnvironment.secret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = alpacaEnvironment.secret;
    if (alpacaEnvironment.secretKey === undefined) delete process.env.ALPACA_API_SECRET_KEY;
    else process.env.ALPACA_API_SECRET_KEY = alpacaEnvironment.secretKey;
  }
});

test('allowPartial returns undersized canonical rows without upstream work', async () => {
  const originalFetch = globalThis.fetch;
  const now = Date.parse('2026-08-21T20:01:00Z');
  const candle = {
    time: Date.parse('2026-08-21T13:30:00Z'),
    open: 597,
    high: 597,
    low: 515,
    close: 559,
    volume: 448_400,
  };
  let upstreamRequests = 0;
  let databaseReads = 0;
  globalThis.fetch = (async () => {
    upstreamRequests += 1;
    throw new Error('Partial lake read must not reach an upstream provider.');
  }) as typeof fetch;

  const db = {
    query: async (text: string) => {
      databaseReads += 1;
      assert.match(text, /from public\.market_candles/);
      return { rowCount: 1, rows: [candle] };
    },
  } as unknown as Db;

  try {
    const result = await getLakeCandles(db, {
      venue: 'stocks',
      symbol: 'UI',
      interval: '1d',
      limit: 1_000,
      end: now,
      refreshTail: true,
      allowPartial: true,
    });

    assert.deepEqual(result, {
      candles: [candle],
      source: 'db',
      refresh: 'degraded',
    });
    assert.equal(databaseReads, 1);
    assert.equal(upstreamRequests, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('empty live bootstraps coalesce identical ranges without suppressing wider ranges', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const alpacaEnvironment = {
    key: process.env.ALPACA_API_KEY,
    keyId: process.env.ALPACA_API_KEY_ID,
    secret: process.env.ALPACA_SECRET_KEY,
    secretKey: process.env.ALPACA_API_SECRET_KEY,
  };
  const now = Date.parse('2026-08-21T20:01:00Z');
  let clockNow = now;
  const candleTime = Date.parse('2026-08-21T13:30:00Z');
  const cached: Array<{
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }> = [];
  const fetchWindows = new Map<
    string,
    {
      provider: string;
      start: number;
      end: number;
      claimToken: string | null;
      claimBucketStart: number | null;
      fetchedAt: number;
    }
  >();
  const claimAttempts: Array<{ start: number; end: number }> = [];
  let upstreamRequests = 0;
  let returnEmpty = true;
  let initialReads = 0;
  let releaseInitialReads!: () => void;
  const initialReadsReady = new Promise<void>((resolve) => {
    releaseInitialReads = resolve;
  });

  delete process.env.ALPACA_API_KEY;
  delete process.env.ALPACA_API_KEY_ID;
  delete process.env.ALPACA_SECRET_KEY;
  delete process.env.ALPACA_API_SECRET_KEY;
  Date.now = () => clockNow;
  globalThis.fetch = (async () => {
    upstreamRequests += 1;
    await new Promise((resolve) => setTimeout(resolve, 25));
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              timestamp: returnEmpty ? null : [candleTime / 1000],
              indicators: {
                quote: [
                  returnEmpty
                    ? {}
                    : {
                        open: [597],
                        high: [597],
                        low: [515],
                        close: [559],
                        volume: [448_400],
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
        if (initialReads < 3) {
          initialReads += 1;
          if (initialReads === 3) releaseInitialReads();
          await initialReadsReady;
          return { rowCount: 0, rows: [] };
        }
        const end = Number(values[3]);
        const limit = Number(values[4]);
        const rows = cached
          .filter((candle) => candle.time <= end)
          .sort((left, right) => right.time - left.time)
          .slice(0, limit);
        return { rowCount: rows.length, rows };
      }
      if (
        text.includes('from public.market_fetch_windows') &&
        text.includes('fetched_at > now() - $7')
      ) {
        const provider = String(values[3]);
        const start = Number(values[4]);
        const end = Number(values[5]);
        // The statement passes the cooldown as a duration and subtracts it from the database clock,
        // which this fake models with the same stubbed `Date.now` it stamps `fetchedAt` with.
        const cutoff = Date.now() - Number(values[6]);
        const found = [...fetchWindows.values()].some(
          (window) =>
            window.provider === provider &&
            window.start <= start &&
            window.end >= end &&
            window.fetchedAt > cutoff,
        );
        return { rowCount: found ? 1 : 0, rows: found ? [{ '?column?': 1 }] : [] };
      }
      if (
        text.includes('insert into public.market_fetch_windows') &&
        text.includes('claim_token')
      ) {
        const provider = String(values[3]);
        const start = Number(values[4]);
        const end = Number(values[5]);
        const claimToken = String(values[6]);
        const claimBucketStart = Number(values[7]);
        const key = `${provider}:${start}:${end}`;
        claimAttempts.push({ start, end });
        const existing = fetchWindows.get(key);
        if (
          existing &&
          (existing.claimToken !== null ||
            (existing.claimBucketStart !== null && existing.claimBucketStart >= claimBucketStart))
        ) {
          return { rowCount: 0, rows: [] };
        }
        fetchWindows.set(key, {
          provider,
          start,
          end,
          claimToken,
          claimBucketStart,
          fetchedAt: existing?.fetchedAt ?? 0,
        });
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('insert into public.market_candles')) {
        const [times, opens, highs, lows, closes, volumes] = values.slice(3) as number[][];
        times!.forEach((time, index) => {
          const replacement = {
            time,
            open: opens![index]!,
            high: highs![index]!,
            low: lows![index]!,
            close: closes![index]!,
            volume: volumes![index]!,
          };
          const existing = cached.findIndex((candle) => candle.time === time);
          if (existing === -1) cached.push(replacement);
          else cached[existing] = replacement;
        });
        return { rowCount: times!.length, rows: [] };
      }
      if (text.includes('insert into public.market_ingestion_state')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('update public.market_fetch_windows') && text.includes('set bars = $9')) {
        const provider = String(values[3]);
        const start = Number(values[4]);
        const end = Number(values[5]);
        const claimToken = String(values[6]);
        const claimBucketStart = Number(values[7]);
        const key = `${provider}:${start}:${end}`;
        const existing = fetchWindows.get(key);
        if (existing?.claimToken !== claimToken || existing.claimBucketStart !== claimBucketStart) {
          return { rowCount: 0, rows: [] };
        }
        fetchWindows.set(key, {
          ...existing,
          claimToken: null,
          fetchedAt: Date.now(),
        });
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      throw new Error(`Unexpected query in empty-bootstrap-claim test: ${text}`);
    },
  } as unknown as Db;

  try {
    const [small, duplicateSmall, wide] = await Promise.all([
      getLakeCandles(db, {
        venue: 'stocks',
        symbol: 'UI',
        interval: '1d',
        limit: 10,
        end: now + 137,
        refreshTail: true,
      }),
      getLakeCandles(db, {
        venue: 'stocks',
        symbol: 'UI',
        interval: '1d',
        limit: 10,
        end: now,
        refreshTail: true,
      }),
      getLakeCandles(db, {
        venue: 'stocks',
        symbol: 'UI',
        interval: '1d',
        limit: 1_000,
        end: now,
        refreshTail: true,
      }),
    ]);

    assert.equal(small.candles.length, 0);
    assert.equal(duplicateSmall.candles.length, 0);
    assert.equal(wide.candles.length, 0);
    // An empty bootstrap obtained no tail bars either, so it is unverified rather than fresh.
    // It is still not `degraded`: nothing failed, and the evidence stays short-lived so the
    // next bucket retries (asserted below).
    assert.equal(small.refresh, 'fresh-unverified');
    assert.equal(wide.refresh, 'fresh-unverified');
    assert.equal(upstreamRequests, 2, 'one identical range and the wider range reach upstream');
    assert.equal(claimAttempts.length, 3);
    assert.equal(new Set(claimAttempts.map(({ start, end }) => `${start}:${end}`)).size, 2);
    assert.equal(claimAttempts.filter(({ start, end }) => start === -10 && end === -10).length, 2);
    assert.equal(
      claimAttempts.filter(({ start, end }) => start === -1_000 && end === -1_000).length,
      1,
    );
    assert.equal(fetchWindows.size, 2, 'the two bootstrap shapes occupy two evidence rows');

    const immediateRetry = await getLakeCandles(db, {
      venue: 'stocks',
      symbol: 'UI',
      interval: '1d',
      limit: 10,
      end: clockNow + 503,
      refreshTail: true,
    });
    assert.equal(immediateRetry.candles.length, 0);
    assert.equal(upstreamRequests, 2, 'empty evidence suppresses retry inside the live bucket');

    clockNow += config.tailRefreshBucketMs * 2;
    returnEmpty = false;
    const [laterBucket, duplicateLaterBucket] = await Promise.all([
      getLakeCandles(db, {
        venue: 'stocks',
        symbol: 'UI',
        interval: '1d',
        limit: 10,
        end: clockNow + 911,
        refreshTail: true,
      }),
      getLakeCandles(db, {
        venue: 'stocks',
        symbol: 'UI',
        interval: '1d',
        limit: 10,
        end: clockNow + 503,
        refreshTail: true,
      }),
    ]);

    assert.equal(laterBucket.candles.length, 1);
    assert.equal(duplicateLaterBucket.candles.length, 1);
    assert.equal(upstreamRequests, 3, 'empty evidence expires on the live refresh cadence');
    assert.deepEqual(claimAttempts.at(-1), { start: -10, end: -10 });
    assert.equal(
      fetchWindows.size,
      2,
      'the later bucket updates the stable row instead of adding one',
    );
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (alpacaEnvironment.key === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = alpacaEnvironment.key;
    if (alpacaEnvironment.keyId === undefined) delete process.env.ALPACA_API_KEY_ID;
    else process.env.ALPACA_API_KEY_ID = alpacaEnvironment.keyId;
    if (alpacaEnvironment.secret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = alpacaEnvironment.secret;
    if (alpacaEnvironment.secretKey === undefined) delete process.env.ALPACA_API_SECRET_KEY;
    else process.env.ALPACA_API_SECRET_KEY = alpacaEnvironment.secretKey;
  }
});

test('one live deadline spans Alpaca calendar and bars before falling back to Yahoo', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalTimeout = config.liveTailFetchTimeoutMs;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const now = Date.parse('2026-08-21T20:20:00Z');
  const candleTime = Date.parse('2026-08-21T13:30:00Z');
  const cached = [
    { time: candleTime, open: 597, high: 597, low: 515, close: 540, volume: 300_000 },
  ];
  let alpacaBarsStarted = 0;
  let alpacaBarsAborted = 0;

  const delayedResponse = (delayMs: number, response: Response, signal?: AbortSignal) =>
    new Promise<Response>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        alpacaBarsAborted += 1;
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve(response);
      }, delayMs);
      signal?.addEventListener('abort', onAbort, { once: true });
    });

  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  config.liveTailFetchTimeoutMs = 80;
  Date.now = () => now;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    const signal = init?.signal ?? undefined;
    if (url.includes('api.alpaca.markets')) {
      return delayedResponse(
        55,
        new Response(JSON.stringify([{ date: '2026-08-21', open: '09:30', close: '16:00' }]), {
          status: 200,
        }),
        signal,
      );
    }
    if (url.includes('data.alpaca.markets')) {
      alpacaBarsStarted += 1;
      return delayedResponse(
        55,
        new Response(
          JSON.stringify({
            bars: [
              {
                t: '2026-08-21T04:00:00Z',
                o: 597,
                h: 597,
                l: 515,
                c: 559,
                v: 450_028,
              },
            ],
            next_page_token: null,
          }),
          { status: 200 },
        ),
        signal,
      );
    }
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              timestamp: [candleTime / 1000],
              indicators: {
                quote: [
                  {
                    open: [597],
                    high: [597],
                    low: [515],
                    close: [559],
                    volume: [448_400],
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
        return { rowCount: cached.length, rows: [...cached].reverse() };
      }
      if (
        text.includes('insert into public.market_fetch_windows') &&
        text.includes('claim_token')
      ) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('insert into public.market_candles')) {
        const [times, opens, highs, lows, closes, volumes] = values.slice(3) as number[][];
        times!.forEach((time, index) => {
          cached[0] = {
            time,
            open: opens![index]!,
            high: highs![index]!,
            low: lows![index]!,
            close: closes![index]!,
            volume: volumes![index]!,
          };
        });
        return { rowCount: times!.length, rows: [] };
      }
      if (text.includes('insert into public.market_ingestion_state')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('update public.market_fetch_windows') && text.includes('set bars = $9')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      throw new Error(`Unexpected query in live-operation-timeout test: ${text}`);
    },
  } as unknown as Db;

  try {
    const result = await getLakeCandles(db, {
      venue: 'stocks',
      symbol: 'UI',
      interval: '1d',
      limit: 1,
      end: now,
      refreshTail: true,
    });

    assert.equal(alpacaBarsStarted, 1, 'the bars request begins after the calendar response');
    assert.equal(alpacaBarsAborted, 1, 'the shared live deadline aborts the second Alpaca step');
    assert.equal(result.candles[0]?.volume, 448_400, 'the complete Yahoo candle remains canonical');
    assert.equal(result.refresh, 'degraded');
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    config.liveTailFetchTimeoutMs = originalTimeout;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('settled Alpaca daily SIP replaces the Yahoo session row without creating a second key', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const now = Date.parse('2026-08-21T20:20:00Z');
  const candleTime = Date.parse('2026-08-21T13:30:00Z');
  const cached = [
    { time: candleTime, open: 597, high: 597, low: 515, close: 559, volume: 448_400 },
  ];
  const providerLogs: string[] = [];
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  Date.now = () => now;
  globalThis.fetch = (async (input) => {
    if (String(input).includes('api.alpaca.markets')) {
      return new Response(JSON.stringify([{ date: '2026-08-21', open: '09:30', close: '16:00' }]), {
        status: 200,
      });
    }
    if (String(input).includes('data.alpaca.markets')) {
      return new Response(
        JSON.stringify({
          bars: [
            {
              t: '2026-08-21T04:00:00Z',
              o: 597,
              h: 597,
              l: 515,
              c: 559,
              v: 450_028,
            },
          ],
          next_page_token: null,
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              timestamp: [candleTime / 1000],
              indicators: {
                quote: [
                  {
                    open: [597],
                    high: [597],
                    low: [515],
                    close: [559],
                    volume: [448_400],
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
        return { rowCount: cached.length, rows: [...cached].reverse() };
      }
      if (text.includes('insert into public.market_fetch_windows')) {
        if (text.includes('claim_token')) {
          return { rowCount: 1, rows: [{ '?column?': 1 }] };
        }
        providerLogs.push(String(values[3]));
        return { rowCount: 1, rows: [] };
      }
      if (text.includes('update public.market_fetch_windows') && text.includes('set bars = $9')) {
        providerLogs.push(String(values[3]));
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('insert into public.market_candles')) {
        const [times, opens, highs, lows, closes, volumes] = values.slice(3) as number[][];
        times!.forEach((time, index) => {
          const replacement = {
            time,
            open: opens![index]!,
            high: highs![index]!,
            low: lows![index]!,
            close: closes![index]!,
            volume: volumes![index]!,
          };
          const existing = cached.findIndex((candle) => candle.time === time);
          if (existing === -1) cached.push(replacement);
          else cached[existing] = replacement;
        });
        return { rowCount: times!.length, rows: [] };
      }
      if (text.includes('insert into public.market_ingestion_state')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      throw new Error(`Unexpected query in SIP daily test: ${text}`);
    },
  } as unknown as Db;

  try {
    const result = await getLakeCandles(db, {
      venue: 'stocks',
      symbol: 'UI',
      interval: '1d',
      limit: 1,
      end: now,
      refreshTail: true,
    });
    assert.deepEqual(result.candles, [
      { time: candleTime, open: 597, high: 597, low: 515, close: 559, volume: 450_028 },
    ]);
    assert.equal(result.refresh, 'fresh');
    assert.equal(cached.length, 1);
    assert.deepEqual(providerLogs.sort(), ['alpaca', 'yahoo']);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('a settled SIP row survives a lower Yahoo fallback after an Alpaca refresh failure', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const alpacaEnvironment = {
    key: process.env.ALPACA_API_KEY,
    keyId: process.env.ALPACA_API_KEY_ID,
    secret: process.env.ALPACA_SECRET_KEY,
    secretKey: process.env.ALPACA_API_SECRET_KEY,
  };
  const now = Date.parse('2026-08-21T20:20:00Z');
  const candleTime = Date.parse('2026-08-21T13:30:00Z');
  let stored = {
    time: candleTime,
    open: 597,
    high: 597,
    low: 515,
    close: 559,
    volume: 450_028,
    sourceProvider: 'alpaca_sip',
  };
  const attemptedProviders: string[] = [];
  const attemptedVolumes: number[] = [];
  let rejectedDowngrades = 0;
  let cacheReads = 0;
  let alpacaBarsRequests = 0;
  let yahooRequests = 0;

  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  Date.now = () => now;
  globalThis.fetch = (async (input) => {
    const url = String(input);
    if (url.includes('api.alpaca.markets')) {
      return new Response(JSON.stringify([{ date: '2026-08-21', open: '09:30', close: '16:00' }]), {
        status: 200,
      });
    }
    if (url.includes('data.alpaca.markets')) {
      alpacaBarsRequests += 1;
      return new Response(JSON.stringify({ message: 'SIP request rejected' }), { status: 403 });
    }
    yahooRequests += 1;
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              timestamp: [candleTime / 1000],
              indicators: {
                quote: [
                  {
                    open: [597],
                    high: [597],
                    low: [515],
                    close: [559],
                    volume: [448_400],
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

  const providerRanks: Record<string, number> = {
    external: 0,
    legacy: 1,
    yahoo: 2,
    alpaca_sip: 3,
  };
  const providerRank = (provider: string): number => providerRanks[provider] ?? -1;
  const db = {
    query: async (text: string, values: unknown[] = []) => {
      if (text.includes('from public.market_candles')) {
        cacheReads += 1;
        return {
          rowCount: 1,
          rows: [
            {
              time: stored.time,
              open: stored.open,
              high: stored.high,
              low: stored.low,
              close: stored.close,
              volume: stored.volume,
            },
          ],
        };
      }
      if (
        text.includes('insert into public.market_fetch_windows') &&
        text.includes('claim_token')
      ) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('insert into public.market_candles')) {
        const [times, opens, highs, lows, closes, volumes, sourceProviders] = values.slice(3) as [
          number[],
          number[],
          number[],
          number[],
          number[],
          number[],
          string[],
        ];
        const incomingProvider = sourceProviders![0]!;
        const incomingVolume = volumes![0]!;
        attemptedProviders.push(incomingProvider);
        attemptedVolumes.push(incomingVolume);

        const hasPriorityGuard =
          text.includes('where case excluded.source_provider') &&
          text.includes('case existing.source_provider');
        if (
          hasPriorityGuard &&
          providerRank(incomingProvider) < providerRank(stored.sourceProvider)
        ) {
          rejectedDowngrades += 1;
          return { rowCount: 0, rows: [] };
        }

        stored = {
          time: times![0]!,
          open: opens![0]!,
          high: highs![0]!,
          low: lows![0]!,
          close: closes![0]!,
          volume: incomingVolume,
          sourceProvider: incomingProvider,
        };
        return { rowCount: 1, rows: [] };
      }
      if (text.includes('insert into public.market_ingestion_state')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('update public.market_fetch_windows') && text.includes('set bars = $9')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      throw new Error(`Unexpected query in SIP downgrade test: ${text}`);
    },
  } as unknown as Db;

  try {
    const result = await getLakeCandles(db, {
      venue: 'stocks',
      symbol: 'UI',
      interval: '1d',
      limit: 1,
      end: now,
      refreshTail: true,
    });

    assert.equal(alpacaBarsRequests, 1);
    assert.equal(yahooRequests, 1);
    assert.deepEqual(attemptedProviders, ['yahoo']);
    assert.deepEqual(attemptedVolumes, [448_400]);
    assert.equal(rejectedDowngrades, 1, 'the guarded upsert refuses the lower-ranked row');
    assert.ok(cacheReads >= 2, 'the response is reread from canonical storage after persistence');
    assert.equal(stored.sourceProvider, 'alpaca_sip');
    assert.equal(stored.volume, 450_028);
    assert.equal(result.refresh, 'degraded');
    assert.equal(result.source, 'db');
    assert.equal(result.candles[0]?.volume, 450_028);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (alpacaEnvironment.key === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = alpacaEnvironment.key;
    if (alpacaEnvironment.keyId === undefined) delete process.env.ALPACA_API_KEY_ID;
    else process.env.ALPACA_API_KEY_ID = alpacaEnvironment.keyId;
    if (alpacaEnvironment.secret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = alpacaEnvironment.secret;
    if (alpacaEnvironment.secretKey === undefined) delete process.env.ALPACA_API_SECRET_KEY;
    else process.env.ALPACA_API_SECRET_KEY = alpacaEnvironment.secretKey;
  }
});

// The three tests below cover the defect that served FONR, CCRN and ZEUS -- all delisted -- as
// `fresh`. Before the fix, `refresh` only observed whether a leg THREW, so a tail refresh that
// obtained nothing was indistinguishable from one that obtained the current bar.

test('a delisted tail keeps its stored series and is fresh-unverified rather than fresh', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const alpacaKeys = [
    'ALPACA_API_KEY',
    'ALPACA_API_KEY_ID',
    'ALPACA_SECRET_KEY',
    'ALPACA_API_SECRET_KEY',
  ] as const;
  const originalAlpacaValues = new Map(alpacaKeys.map((key) => [key, process.env[key]] as const));
  for (const key of alpacaKeys) delete process.env[key];

  const now = Date.UTC(2026, 8, 17, 20, 1);
  const candleTime = Date.UTC(2026, 5, 2, 13, 30); // FONR's real final session
  const cached = [
    { time: candleTime, open: 19.09, high: 19.155, low: 19.08, close: 19.09, volume: 958_240 },
  ];
  let yahooRequests = 0;

  Date.now = () => now;
  // Yahoo's canonical "nothing here" shape for a symbol that no longer trades: a result shell
  // with an exactly empty quote and no timestamp. parseYahooCandles returns [] for it rather
  // than throwing, which is what used to leave `failed` at 0 and score the refresh fresh.
  globalThis.fetch = (async () => {
    yahooRequests += 1;
    return new Response(
      JSON.stringify({
        chart: {
          result: [{ meta: { symbol: 'FONR' }, indicators: { quote: [{}] } }],
          error: null,
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const db = {
    query: async (text: string) => {
      if (text.includes('from public.market_candles')) {
        return { rowCount: cached.length, rows: [...cached].reverse() };
      }
      if (text.includes('from public.market_fetch_windows')) {
        return { rowCount: 0, rows: [] };
      }
      if (text.includes('update public.market_fetch_windows') && text.includes('set bars = $9')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('insert into public.market_fetch_windows')) {
        return { rowCount: 1, rows: text.includes('claim_token') ? [{ '?column?': 1 }] : [] };
      }
      throw new Error(`Unexpected query in delisted-tail test: ${text}`);
    },
  } as unknown as Db;

  try {
    const result = await getLakeCandles(db, {
      venue: 'stocks',
      symbol: 'FONR',
      interval: '1d',
      limit: 1,
      end: now,
      refreshTail: true,
    });

    assert.ok(yahooRequests > 0, 'the tail refresh really did call upstream');
    assert.equal(result.refresh, 'fresh-unverified');
    // The contract that matters most: a symbol whose series simply ended keeps that series.
    // An empty upstream answer must never be mistaken for an empty series.
    assert.deepEqual(result.candles, cached);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    for (const [key, value] of originalAlpacaValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('a head that returns rows cannot certify a tail that returned none', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const alpacaKeys = [
    'ALPACA_API_KEY',
    'ALPACA_API_KEY_ID',
    'ALPACA_SECRET_KEY',
    'ALPACA_API_SECRET_KEY',
  ] as const;
  const originalAlpacaValues = new Map(alpacaKeys.map((key) => [key, process.env[key]] as const));
  for (const key of alpacaKeys) delete process.env[key];

  const now = Date.UTC(2026, 8, 17, 20, 1);
  const tailTime = Date.UTC(2026, 5, 2, 13, 30);
  const headTime = Date.UTC(2026, 4, 29, 13, 30);
  const cached = [
    { time: tailTime, open: 19.09, high: 19.155, low: 19.08, close: 19.09, volume: 958_240 },
  ];
  const emptyChart = {
    chart: { result: [{ meta: { symbol: 'FONR' }, indicators: { quote: [{}] } }], error: null },
  };
  const headChart = {
    chart: {
      result: [
        {
          timestamp: [headTime / 1000],
          indicators: {
            quote: [{ open: [19.05], high: [19.1], low: [19.04], close: [19.1], volume: [336_767] }],
          },
        },
      ],
      error: null,
    },
  };

  Date.now = () => now;
  // The head range ends before the stored minimum; the live tail range runs up to `now`.
  globalThis.fetch = (async (input) => {
    const period2 = Number(new URL(String(input)).searchParams.get('period2')) * 1000;
    const isHead = period2 < tailTime;
    return new Response(JSON.stringify(isHead ? headChart : emptyChart), { status: 200 });
  }) as typeof fetch;

  const db = {
    query: async (text: string, values: unknown[] = []) => {
      if (text.includes('from public.market_candles')) {
        return { rowCount: cached.length, rows: [...cached].reverse() };
      }
      if (text.includes('from public.market_fetch_windows')) {
        return { rowCount: 0, rows: [] };
      }
      if (text.includes('insert into public.market_candles')) {
        const [times] = values.slice(3) as number[][];
        return { rowCount: times!.length, rows: [] };
      }
      if (text.includes('insert into public.market_ingestion_state')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('update public.market_fetch_windows') && text.includes('set bars = $9')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('insert into public.market_fetch_windows')) {
        return { rowCount: 1, rows: text.includes('claim_token') ? [{ '?column?': 1 }] : [] };
      }
      throw new Error(`Unexpected query in split-range test: ${text}`);
    },
  } as unknown as Db;

  try {
    const result = await getLakeCandles(db, {
      venue: 'stocks',
      symbol: 'FONR',
      interval: '1d',
      limit: 50,
      end: now,
      refreshTail: true,
    });

    // Only the refreshTail leg may certify the tail. Counting every range would score this
    // 'fresh' on the strength of backfilled history the live tail never saw.
    assert.equal(result.refresh, 'fresh-unverified');
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    for (const [key, value] of originalAlpacaValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('a live tail that loses its claim is deferred, not fresh and not unverified', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const now = Date.UTC(2026, 8, 17, 20, 1);
  const candleTime = Date.UTC(2026, 8, 16, 13, 30);
  const cached = [
    { time: candleTime, open: 100, high: 101, low: 99, close: 100.5, volume: 250_000 },
  ];
  // The bar the claim holder is fetching while this request waits: today's session.
  const ownerCandle = {
    time: Date.UTC(2026, 8, 17, 13, 30),
    open: 100.5,
    high: 104,
    low: 100,
    close: 103.25,
    volume: 410_000,
  };
  let heldChecks = 0;
  let upstreamRequests = 0;

  Date.now = () => now;
  globalThis.fetch = (async () => {
    upstreamRequests += 1;
    throw new Error('the claim holder owns this refresh; no other request may call upstream');
  }) as typeof fetch;

  const db = {
    query: async (text: string, values: unknown[] = []) => {
      if (text.includes('from public.market_candles')) {
        const limit = Number(values[4]);
        return { rowCount: cached.length, rows: [...cached].reverse().slice(0, limit) };
      }
      if (
        text.includes('insert into public.market_fetch_windows') &&
        text.includes('claim_token')
      ) {
        // Another request already holds this series' tail lease for the current bucket.
        return { rowCount: 0, rows: [] };
      }
      if (text.includes('from public.market_fetch_windows') && text.includes('bars > 0')) {
        // The shared receipt: whoever held the claim completed it with bars, moments ago.
        receiptReads.push(values);
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (
        text.includes('from public.market_fetch_windows') &&
        text.includes('claim_expires_at >')
      ) {
        // The owner is still fetching on the first two looks, then writes today's bar and
        // completes the claim, exactly the order `getLakeCandles` itself uses.
        heldChecks += 1;
        assert.deepEqual(values, ['stocks', 'UI', '1d', 'yahoo', 0, 0]);
        if (heldChecks < 3) return { rowCount: 1, rows: [{ '?column?': 1 }] };
        if (!cached.includes(ownerCandle)) cached.push(ownerCandle);
        return { rowCount: 0, rows: [] };
      }
      throw new Error(`Unexpected query in lost-claim test: ${text}`);
    },
  } as unknown as Db;
  const receiptReads: unknown[][] = [];

  try {
    const result = await getLakeCandles(db, {
      venue: 'stocks',
      symbol: 'UI',
      interval: '1d',
      limit: 1,
      end: now,
      refreshTail: true,
    });

    assert.equal(upstreamRequests, 0, 'losing the claim means no upstream work happened at all');
    // This request refreshed nothing, so it still must not claim `fresh`. But it is not
    // evidence of a dark upstream either, and scoring it `fresh-unverified` is what made
    // that token useless: the claim bucket is capped at 10s and the chart's SSE relay
    // polls on exactly that period, so a charted symbol lands here routinely.
    assert.equal(result.refresh, 'deferred');
    // It waited for the holder instead of re-reading at once, so it serves the bar the
    // holder wrote rather than the previous session the holder was replacing.
    assert.equal(heldChecks, 3);
    assert.deepEqual(result.candles, [ownerCandle]);
    // The deferral was checked against the populated series' stable claim, (0, 0), with
    // a bars-only predicate, inside three tail-refresh buckets.
    assert.equal(receiptReads.length, 1);
    assert.deepEqual(receiptReads[0]!.slice(0, 6), ['stocks', 'UI', '1d', 'yahoo', 0, 0]);
    assert.equal(receiptReads[0]![6], 3 * config.tailRefreshBucketMs);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('a deferred tail nobody has obtained a bar for lately is fresh-unverified', async () => {
  // The other half of the claim being shared. `procharting-app` runs two replicas whose
  // relays poll on the same 10s period the claim buckets use, and poll phases are stable,
  // so the same replica loses the claim on every bucket -- and never observes the empty
  // answer a dark upstream gives the winner. It reads the winner's receipt instead: a
  // completion with zero bars, or none at all, inside three buckets is the outage, and
  // the deferral is reported as unverified so that replica's viewers learn of it too.
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const now = Date.UTC(2026, 8, 17, 20, 1);
  const candleTime = Date.UTC(2026, 8, 16, 13, 30);
  const cached = [
    { time: candleTime, open: 100, high: 101, low: 99, close: 100.5, volume: 250_000 },
  ];
  let upstreamRequests = 0;

  Date.now = () => now;
  globalThis.fetch = (async () => {
    upstreamRequests += 1;
    throw new Error('the claim holder owns this refresh; no other request may call upstream');
  }) as typeof fetch;

  const db = {
    query: async (text: string) => {
      if (text.includes('from public.market_candles')) {
        return { rowCount: cached.length, rows: [...cached].reverse() };
      }
      if (
        text.includes('insert into public.market_fetch_windows') &&
        text.includes('claim_token')
      ) {
        return { rowCount: 0, rows: [] };
      }
      if (text.includes('from public.market_fetch_windows') && text.includes('bars > 0')) {
        // The winner completed the bucket -- with nothing. Bars, not completions: the
        // plain recency check has no `bars` predicate and would read this as a fetch.
        return { rowCount: 0, rows: [] };
      }
      if (
        text.includes('from public.market_fetch_windows') &&
        text.includes('claim_expires_at >')
      ) {
        // ...and has already finished, so there is no holder left to wait for.
        return { rowCount: 0, rows: [] };
      }
      throw new Error(`Unexpected query in unvouched-deferral test: ${text}`);
    },
  } as unknown as Db;

  try {
    const result = await getLakeCandles(db, {
      venue: 'stocks',
      symbol: 'UI',
      interval: '1d',
      limit: 1,
      end: now,
      refreshTail: true,
    });
    assert.equal(upstreamRequests, 0);
    assert.equal(result.refresh, 'fresh-unverified');
    assert.deepEqual(result.candles, cached);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('a dropped terminal quote row does not make a real tail look unverified', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const alpacaKeys = [
    'ALPACA_API_KEY',
    'ALPACA_API_KEY_ID',
    'ALPACA_SECRET_KEY',
    'ALPACA_API_SECRET_KEY',
  ] as const;
  const originalAlpacaValues = new Map(alpacaKeys.map((key) => [key, process.env[key]] as const));
  for (const key of alpacaKeys) delete process.env[key];

  const now = Date.UTC(2026, 8, 17, 20, 1);
  const settledTime = Date.UTC(2026, 8, 16, 13, 30);
  const quoteTime = Date.UTC(2026, 8, 17, 20, 0);
  const cached = [
    { time: settledTime, open: 100, high: 101, low: 99, close: 100.5, volume: 250_000 },
  ];

  Date.now = () => now;
  // One real settled bar plus the flat zero-volume observation `omitYahooTerminalLiveQuote`
  // removes. The tail was genuinely refreshed, so dropping that row must not zero the count.
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: { symbol: 'UI', regularMarketTime: Math.floor(quoteTime / 1000) },
              timestamp: [settledTime / 1000, quoteTime / 1000],
              indicators: {
                quote: [
                  {
                    open: [100, 100.5],
                    high: [101, 100.5],
                    low: [99, 100.5],
                    close: [100.5, 100.5],
                    volume: [250_000, 0],
                  },
                ],
              },
            },
          ],
          error: null,
        },
      }),
      { status: 200 },
    )) as typeof fetch;

  const db = {
    query: async (text: string, values: unknown[] = []) => {
      if (text.includes('from public.market_candles')) {
        const limit = Number(values[4]);
        return { rowCount: cached.length, rows: [...cached].reverse().slice(0, limit) };
      }
      if (text.includes('from public.market_fetch_windows')) return { rowCount: 0, rows: [] };
      if (text.includes('insert into public.market_candles')) {
        const [times] = values.slice(3) as number[][];
        return { rowCount: times!.length, rows: [] };
      }
      if (text.includes('insert into public.market_ingestion_state')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('update public.market_fetch_windows') && text.includes('set bars = $9')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('insert into public.market_fetch_windows')) {
        return { rowCount: 1, rows: text.includes('claim_token') ? [{ '?column?': 1 }] : [] };
      }
      throw new Error(`Unexpected query in dropped-quote-row test: ${text}`);
    },
  } as unknown as Db;

  try {
    const result = await getLakeCandles(db, {
      venue: 'stocks',
      symbol: 'UI',
      interval: '1d',
      limit: 1,
      end: now,
      refreshTail: true,
    });

    assert.equal(result.refresh, 'fresh');
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    for (const [key, value] of originalAlpacaValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

for (const { name, rows, storedRejected, refresh } of [
  {
    // CMI's Monday: Yahoo's newest row has its open above its high, so the stored tail would
    // stop a session short of the quote.
    name: 'a rejected newest provider row makes the live tail degraded, not fresh',
    rows: [
      [100, 101, 99, 100.5, 250_000],
      [536.15, 535.495, 521.39, 522.13, 1_229_909],
    ],
    storedRejected: false,
    refresh: 'degraded',
  },
  {
    // A Yahoo-only series after the close: the session's minute fold is stored, and Yahoo's own
    // row for it is still impossible. The served tail is the stored bar, not a short one.
    name: 'a rejected newest row the lake already holds leaves the tail fresh',
    rows: [
      [100, 101, 99, 100.5, 250_000],
      [536.15, 535.495, 521.39, 522.13, 1_229_909],
    ],
    storedRejected: true,
    refresh: 'fresh',
  },
  {
    name: 'an impossible older provider row leaves a valid newest row fresh',
    rows: [
      [536.15, 535.495, 521.39, 522.13, 1_229_909],
      [100, 101, 99, 100.5, 250_000],
    ],
    storedRejected: false,
    refresh: 'fresh',
  },
] as const) {
  test(name, async () => {
    const originalFetch = globalThis.fetch;
    const originalNow = Date.now;
    const alpacaKeys = [
      'ALPACA_API_KEY',
      'ALPACA_API_KEY_ID',
      'ALPACA_SECRET_KEY',
      'ALPACA_API_SECRET_KEY',
    ] as const;
    const originalAlpacaValues = new Map(alpacaKeys.map((key) => [key, process.env[key]] as const));
    for (const key of alpacaKeys) delete process.env[key];

    const now = Date.UTC(2026, 9, 19, 20, 43);
    const times = [Date.UTC(2026, 9, 16, 13, 30), Date.UTC(2026, 9, 19, 13, 30)];
    const cached = [
      { time: times[0]!, open: 100, high: 101, low: 99, close: 100.5, volume: 250_000 },
      ...(storedRejected
        ? [
            {
              time: times[1]!,
              open: 536.15,
              high: 536.59,
              low: 521.39,
              close: 522.4,
              volume: 16_578,
            },
          ]
        : []),
    ];

    Date.now = () => now;
    // No trading-period meta, so no forming-bar recovery runs: the rows reach the boundary as is.
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { symbol: 'CMI' },
                timestamp: times.map((time) => time / 1000),
                indicators: {
                  quote: [
                    {
                      open: rows.map((row) => row[0]),
                      high: rows.map((row) => row[1]),
                      low: rows.map((row) => row[2]),
                      close: rows.map((row) => row[3]),
                      volume: rows.map((row) => row[4]),
                    },
                  ],
                },
              },
            ],
            error: null,
          },
        }),
        { status: 200 },
      )) as typeof fetch;

    const upserted: number[] = [];
    const db = {
      query: async (text: string, values: unknown[] = []) => {
        if (text.includes('from public.market_candles')) {
          const limit = Number(values[4]);
          return { rowCount: cached.length, rows: [...cached].reverse().slice(0, limit) };
        }
        if (text.includes('from public.market_fetch_windows')) return { rowCount: 0, rows: [] };
        if (text.includes('insert into public.market_candles')) {
          const [times] = values.slice(3) as number[][];
          upserted.push(...times!);
          return { rowCount: times!.length, rows: [] };
        }
        if (text.includes('insert into public.market_ingestion_state')) {
          return { rowCount: 1, rows: [{ '?column?': 1 }] };
        }
        if (text.includes('update public.market_fetch_windows') && text.includes('set bars = $9')) {
          return { rowCount: 1, rows: [{ '?column?': 1 }] };
        }
        if (text.includes('insert into public.market_fetch_windows')) {
          return { rowCount: 1, rows: text.includes('claim_token') ? [{ '?column?': 1 }] : [] };
        }
        throw new Error(`Unexpected query in rejected-tail test: ${text}`);
      },
    } as unknown as Db;

    try {
      const result = await getLakeCandles(db, {
        venue: 'stocks',
        symbol: 'CMI',
        interval: '1d',
        limit: 2,
        end: now,
        refreshTail: true,
      });

      assert.equal(result.refresh, refresh);
      // The valid row is still persisted either way; only the verdict changes.
      assert.equal(upserted.length, 1);
    } finally {
      globalThis.fetch = originalFetch;
      Date.now = originalNow;
      for (const [key, value] of originalAlpacaValues) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
}
