import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  backfillSeries,
  getBackfillSummaryExitCode,
  PARTIAL_FAILURE_EXIT_CODE,
  parseArgs,
  parseSymbolsFile,
  SeriesBackfillError,
  type BackfillDependencyOverrides,
} from '../src/backfill.ts';
import type { IngestionState } from '../src/db.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const backfillEntry = fileURLToPath(new URL('../src/backfill.ts', import.meta.url));

const mergeConnectedState = (
  state: IngestionState,
  oldestTime: number,
  newestTime: number,
  coverageStart: number,
  coverageEnd: number,
  adjacencyMs: number,
): boolean => {
  const currentOldest = state.oldestTime;
  const currentNewest = state.newestTime;
  let connected = currentOldest === null || currentNewest === null;
  if (currentOldest !== null && currentNewest !== null) {
    const certifiedFrontier =
      state.tailContiguous && state.tailCursor !== null
        ? Math.max(currentNewest, state.tailCursor)
        : currentNewest;
    connected =
      coverageStart <= certifiedFrontier + adjacencyMs &&
      coverageEnd >= currentOldest - adjacencyMs;
  }
  if (!connected) return false;

  state.oldestTime = Math.min(state.oldestTime ?? oldestTime, oldestTime);
  state.newestTime = Math.max(state.newestTime ?? newestTime, newestTime);
  state.unavailableUntil = null;
  return true;
};

test('parseSymbolsFile strips comments, normalizes, validates, and deduplicates', () => {
  assert.deepEqual(parseSymbolsFile('\ufeffaapl\r\nBRK-B # class B\n\n# ignored\nAAPL\n^gspc\n'), [
    'AAPL',
    'BRK-B',
    '^GSPC',
  ]);
  assert.throws(() => parseSymbolsFile('AAPL\nBAD/SYMBOL\n'), /Invalid symbols: BAD\/SYMBOL/);
});

test('parseArgs validates bulk-run options instead of silently dropping mistakes', () => {
  const args = parseArgs([
    '--symbols=aapl,AAPL,brk-b',
    '--intervals=1m,1d',
    '--sleep-ms=0',
    '--max-windows=2',
    '--tail-only=1',
  ]);
  assert.deepEqual(args.symbols, ['AAPL', 'BRK-B']);
  assert.deepEqual(args.intervals, ['1m', '1d']);
  assert.equal(args.sleepMs, 0);
  assert.equal(args.maxWindows, 2);
  assert.equal(args.tailOnly, true);
  assert.equal(args.cacheUnsupported, true);
  assert.equal(parseArgs(['--symbols=AAPL']).tailOnly, false);
  assert.equal(parseArgs(['--symbols=AAPL', '--to=2026-08-07']).cacheUnsupported, false);
  // The nightly session guard's bound: 1 ms before today's 09:30 New York open.
  assert.equal(
    parseArgs(['--symbols=AAPL', '--to=2026-12-09T14:29:59.999Z']).to,
    Date.parse('2026-12-09T14:30:00Z') - 1,
  );

  assert.throws(
    () => parseArgs(['--symbols=AAPL', '--intervals=1d,2h']),
    /Invalid --intervals: 2h/,
  );
  assert.throws(() => parseArgs(['--symbols=BAD\/SYMBOL']), /Invalid symbols: BAD\/SYMBOL/);
  assert.throws(
    () => parseArgs(['--symbols=AAPL', '--max-windows=0']),
    /--max-windows must be an integer >= 1/,
  );
  assert.throws(
    () => parseArgs(['--symbols=AAPL', '--max-windows=9007199254740992']),
    /--max-windows must be an integer >= 1/,
  );
  assert.throws(
    () => parseArgs(['--symbols=AAPL', '--tail-only=yes']),
    /--tail-only must be 0 or 1/,
  );
  assert.throws(
    () => parseArgs(['--symbols=AAPL', '--from=2026-01-02', '--to=2026-01-01']),
    /--from must be earlier than --to/,
  );
  assert.throws(() => parseArgs(['--symbols=AAPL', '--unknown=yes']), /Unknown or malformed/);
  assert.throws(() => parseArgs(['--symbols', 'AAPL']), /Unknown or malformed/);
  assert.throws(
    () => parseArgs(['--symbols=AAPL', '--symbols=MSFT']),
    /Duplicate option: --symbols/,
  );
});

test('backfill reserves status 10 for recoverable series failures only', async () => {
  assert.equal(PARTIAL_FAILURE_EXIT_CODE, 10);
  assert.equal(getBackfillSummaryExitCode(0), 0);
  assert.equal(getBackfillSummaryExitCode(1), PARTIAL_FAILURE_EXIT_CODE);
  assert.equal(getBackfillSummaryExitCode(12_690), PARTIAL_FAILURE_EXIT_CODE);
  const state: IngestionState = {
    oldestTime: null,
    newestTime: null,
    tailCursor: null,
    tailProvider: null,
    tailContiguous: true,
    unavailableUntil: null,
  };
  const args = {
    venue: 'stocks' as const,
    symbols: ['AAPL'],
    intervals: ['1d' as const],
    from: 0,
    to: Date.UTC(2026, 7, 7),
    sleepMs: 0,
    maxWindows: 1,
    cacheUnsupported: true,
  };
  const fakeDb = {} as Parameters<typeof backfillSeries>[0];

  await assert.rejects(
    backfillSeries(fakeDb, args, 'AAPL', '1d', {
      getIngestionState: async () => state,
      getStockProviderMode: () => 'yahoo',
      findRecentEmptyWindowCoveringEnd: async () => null,
      fetchStockCandlesForPersistence: async () => {
        throw new Error('upstream unavailable');
      },
    }),
    (error) => error instanceof SeriesBackfillError && /upstream unavailable/.test(error.message),
  );

  const databaseError = new Error('database disconnected');
  await assert.rejects(
    backfillSeries(fakeDb, args, 'AAPL', '1d', {
      getIngestionState: async () => {
        throw databaseError;
      },
    }),
    (error) => error === databaseError && !(error instanceof SeriesBackfillError),
  );
});

test('backfill CLI uses status 2 for fatal argument and infrastructure setup errors', () => {
  const result = spawnSync(
    process.execPath,
    ['--experimental-strip-types', backfillEntry, '--unknown=yes'],
    {
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: 'postgresql://unused' },
      timeout: 10_000,
    },
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /\[backfill\] fatal: Unknown or malformed option/);
});

test('backfill omits invalid provider bars, warns with context, and preserves valid neighbors', async () => {
  const to = Date.UTC(2026, 7, 7, 12);
  const validTime = to - 2 * MINUTE_MS;
  const invalidTime = to - MINUTE_MS;
  const persisted: Array<{ time: number; volume: number }> = [];
  const warnings: string[] = [];
  const originalWarn = console.warn;
  const dependencies = {
    getIngestionState: async () => ({
      oldestTime: null,
      newestTime: null,
      tailCursor: null,
      tailProvider: null,
      tailContiguous: true,
      unavailableUntil: null,
    }),
    getStockProviderMode: () => 'yahoo' as const,
    findRecentEmptyWindowCoveringEnd: async () => null,
    fetchStockCandlesForPersistence: async (_symbol, _interval, start, end) => ({
      candles: [
        { time: validTime, open: 100, high: 102, low: 99, close: 101, volume: 0 },
        { time: invalidTime, open: 100, high: 102, low: 99, close: 101, volume: -1 },
      ],
      provider: 'yahoo' as const,
      coverageStart: start,
      coverageEnd: end,
    }),
    upsertCandles: async (_db, _venue, _symbol, _interval, candles) => {
      persisted.push(...candles);
      return candles.length;
    },
    updateIngestionState: async () => true,
    // Pin the clock to the window being backfilled. Provider retention is measured
    // backwards from "now", so leaving this to the real clock silently retires the
    // case: this fixture stopped exercising the resume path on 2026-08-17T05:59Z,
    // when the Yahoo 1m floor (now - 30d + 6h) overtook its start.
    now: () => to,
    sleep: async () => {},
  } satisfies BackfillDependencyOverrides;

  console.warn = (...values: unknown[]) => warnings.push(values.map(String).join(' '));
  try {
    await backfillSeries(
      {} as Parameters<typeof backfillSeries>[0],
      {
        venue: 'stocks',
        symbols: ['AAPL'],
        intervals: ['1d'],
        from: 0,
        to,
        sleepMs: 0,
        maxWindows: 1,
      },
      'AAPL',
      '1d',
      dependencies,
    );
  } finally {
    console.warn = originalWarn;
  }

  assert.deepEqual(persisted, [
    { time: validTime, open: 100, high: 102, low: 99, close: 101, volume: 0 },
  ]);
  assert.equal(warnings.length, 1);
  for (const field of [
    'venue=stocks',
    'symbol=AAPL',
    'interval=1d',
    `time=${invalidTime}`,
    'provider=yahoo',
    'reason=volume must be finite',
  ]) {
    assert.match(warnings[0]!, new RegExp(field));
  }
});

test('max-windows=1 tail cursor advances across an empty page and resumes the next run', async () => {
  const to = Date.UTC(2026, 7, 7, 12);
  const storedNewest = to - 20 * DAY_MS;
  const state: IngestionState = {
    oldestTime: storedNewest - DAY_MS,
    newestTime: storedNewest,
    tailCursor: null,
    tailProvider: null,
    tailContiguous: true,
    unavailableUntil: null,
  };
  const requests: Array<{ start: number; end: number }> = [];
  const dependencies = {
    getIngestionState: async () => ({ ...state }),
    getStockProviderMode: () => 'yahoo' as const,
    fetchStockCandlesForPersistence: async (
      _symbol: string,
      _interval: string,
      start: number,
      end: number,
    ) => {
      requests.push({ start, end });
      return {
        candles:
          requests.length === 1
            ? []
            : [
                {
                  time: end - MINUTE_MS,
                  open: 1,
                  high: 2,
                  low: 0.5,
                  close: 1.5,
                  volume: 10,
                },
              ],
        provider: 'yahoo' as const,
        coverageStart: start,
        coverageEnd: end,
      };
    },
    upsertCandles: async () => 1,
    updateIngestionState: async (
      _db: unknown,
      _venue: unknown,
      _symbol: unknown,
      _interval: unknown,
      oldestTime: number,
      newestTime: number,
      coverageStart: number,
      coverageEnd: number,
      adjacencyMs: number,
    ) => {
      return mergeConnectedState(
        state,
        oldestTime,
        newestTime,
        coverageStart,
        coverageEnd,
        adjacencyMs,
      );
    },
    updateTailCursor: async (
      _db: unknown,
      _venue: unknown,
      _symbol: unknown,
      _interval: unknown,
      cursor: number,
      provider: 'yahoo' | 'alpaca',
      contiguous: boolean,
    ) => {
      state.tailCursor = cursor;
      state.tailProvider = provider;
      state.tailContiguous = contiguous;
    },
    // Pin the clock to the window being backfilled. Provider retention is measured
    // backwards from "now", so leaving this to the real clock silently retires the
    // case: this fixture stopped exercising the resume path on 2026-08-17T05:59Z,
    // when the Yahoo 1m floor (now - 30d + 6h) overtook its start.
    now: () => to,
    sleep: async () => {},
  } satisfies BackfillDependencyOverrides;
  const args = {
    venue: 'stocks' as const,
    symbols: ['AAPL'],
    intervals: ['1m' as const],
    from: state.oldestTime!,
    to,
    sleepMs: 0,
    maxWindows: 1,
  };

  await backfillSeries(
    {} as Parameters<typeof backfillSeries>[0],
    args,
    'AAPL',
    '1m',
    dependencies,
  );
  const firstWindow = requests[0]!;
  assert.equal(state.newestTime, storedNewest, 'an empty page does not invent a candle bound');
  assert.equal(state.tailCursor, firstWindow.end, 'empty wall-clock coverage is persisted');

  await backfillSeries(
    {} as Parameters<typeof backfillSeries>[0],
    args,
    'AAPL',
    '1m',
    dependencies,
  );
  const secondWindow = requests[1]!;
  assert.ok(secondWindow.start <= firstWindow.end, 'the resumed request overlaps the boundary');
  assert.ok(secondWindow.end > firstWindow.end, 'the second run advances past the empty page');
  assert.ok(state.newestTime! > storedNewest, 'a later contiguous candle advances newest_time');
});

test('tail-only maintenance skips the older-history loop for an existing series', async () => {
  const to = Date.UTC(2026, 7, 23, 12);
  const storedNewest = to - 17 * DAY_MS;
  const requests: Array<{ start: number; end: number }> = [];
  let historyLookups = 0;
  const dependencies = {
    getIngestionState: async () => ({
      oldestTime: Date.UTC(2020, 0, 2),
      newestTime: storedNewest,
      tailCursor: null,
      tailProvider: 'yahoo' as const,
      tailContiguous: true,
      unavailableUntil: null,
    }),
    getStockProviderMode: () => 'yahoo' as const,
    findRecentEmptyWindowCoveringEnd: async () => {
      historyLookups += 1;
      return null;
    },
    fetchStockCandlesForPersistence: async (
      _symbol: string,
      _interval: string,
      start: number,
      end: number,
    ) => {
      requests.push({ start, end });
      return {
        candles: [{ time: end - DAY_MS, open: 100, high: 102, low: 99, close: 101, volume: 10 }],
        provider: 'yahoo' as const,
        coverageStart: start,
        coverageEnd: end,
      };
    },
    upsertCandles: async () => 1,
    updateIngestionState: async () => true,
    updateTailCursor: async () => {},
    now: () => to,
    sleep: async () => {},
  } satisfies BackfillDependencyOverrides;

  await backfillSeries(
    {} as Parameters<typeof backfillSeries>[0],
    {
      venue: 'stocks',
      symbols: ['AAPL'],
      intervals: ['1d'],
      from: 0,
      to,
      sleepMs: 0,
      maxWindows: 1,
      tailOnly: true,
    },
    'AAPL',
    '1d',
    dependencies,
  );

  assert.equal(requests.length, 1);
  assert.ok(requests[0]!.start >= storedNewest - DAY_MS);
  assert.equal(requests[0]!.end, to);
  assert.equal(historyLookups, 0);
});

test('tail-only maintenance seeds a new series with one bounded 500-bar window', async () => {
  const to = Date.UTC(2026, 7, 23, 12);
  const requests: Array<{ start: number; end: number }> = [];
  const dependencies = {
    getIngestionState: async () => ({
      oldestTime: null,
      newestTime: null,
      tailCursor: null,
      tailProvider: null,
      tailContiguous: true,
      unavailableUntil: null,
    }),
    getStockProviderMode: () => 'yahoo' as const,
    findRecentEmptyWindowCoveringEnd: async () => assert.fail('history lookup must be skipped'),
    fetchStockCandlesForPersistence: async (
      _symbol: string,
      _interval: string,
      start: number,
      end: number,
    ) => {
      requests.push({ start, end });
      return {
        candles: [{ time: end - DAY_MS, open: 100, high: 102, low: 99, close: 101, volume: 10 }],
        provider: 'yahoo' as const,
        coverageStart: start,
        coverageEnd: end,
      };
    },
    upsertCandles: async () => 1,
    updateIngestionState: async () => true,
    updateTailCursor: async () => {},
    now: () => to,
    sleep: async () => {},
  } satisfies BackfillDependencyOverrides;

  await backfillSeries(
    {} as Parameters<typeof backfillSeries>[0],
    {
      venue: 'stocks',
      symbols: ['NEW'],
      intervals: ['1d'],
      from: 0,
      to,
      sleepMs: 0,
      maxWindows: 1,
      tailOnly: true,
    },
    'NEW',
    '1d',
    dependencies,
  );

  assert.deepEqual(requests, [{ start: to - 500 * DAY_MS, end: to }]);
});

test('a contested intraday session is stored on the price of its daily bar', async () => {
  // SKYD's hour of 2026-10-13: Alpaca serves 7.07 and the lake's day closed at 9.27.
  const time = Date.UTC(2026, 9, 13, 19, 30);
  const day = (close: number) => ({
    time: Date.UTC(2026, 9, 13, 13, 30),
    open: close,
    high: close,
    low: close,
    close,
    volume: 1_000,
    sourceProvider: 'alpaca_sip' as const,
  });
  const written: number[] = [];
  const dependencies = {
    getIngestionState: async () => ({
      oldestTime: null,
      newestTime: null,
      tailCursor: null,
      tailProvider: null,
      tailContiguous: true,
      unavailableUntil: null,
    }),
    getStockProviderMode: () => 'alpaca' as const,
    fetchStockCandlesForPersistence: async (
      _symbol: string,
      _interval: string,
      start: number,
      end: number,
    ) => ({
      candles: [],
      provider: 'alpaca' as const,
      providers: ['alpaca' as const],
      coverageStart: start,
      coverageEnd: end,
      degraded: false,
      contested: {
        sessions: [{ sipDay: day(7.07), candles: [{ ...day(7.07), time }] }],
        days: [
          { ...day(7.07), isUnproven: true as const, isDisputed: true as const, yahooClose: 9.27 },
        ],
        isYahooRead: true,
      },
    }),
    upsertCandles: async (
      _db: unknown,
      _venue: string,
      _symbol: string,
      _interval: string,
      rows,
    ) => {
      written.push(...rows.map(({ close }) => close));
      return rows.length;
    },
    updateIngestionState: async () => true,
    updateTailCursor: async () => {},
    now: () => time + 2 * DAY_MS,
    sleep: async () => {},
  } satisfies BackfillDependencyOverrides;
  await backfillSeries(
    { query: async () => ({ rows: [day(9.27)] }) } as unknown as Parameters<
      typeof backfillSeries
    >[0],
    {
      venue: 'stocks',
      symbols: ['SKYD'],
      intervals: ['1h'],
      from: 0,
      to: time + DAY_MS,
      sleepMs: 0,
      maxWindows: 1,
      tailOnly: true,
    },
    'SKYD',
    '1h',
    dependencies,
  );
  assert.deepEqual(written, [9.27]);
});

test("backfill records Yahoo's first trade date after the candles of the response that carried it", async () => {
  const to = Date.UTC(2026, 7, 23, 12);
  const firstTradeTime = Date.UTC(1980, 11, 12, 14, 30);
  const empty: IngestionState = {
    oldestTime: null,
    newestTime: null,
    tailCursor: null,
    tailProvider: null,
    tailContiguous: true,
    unavailableUntil: null,
  };
  const run = async (state: IngestionState, tailOnly: boolean, carried: boolean) => {
    const writes: string[] = [];
    const dependencies = {
      getIngestionState: async () => ({ ...state }),
      getStockProviderMode: () => 'yahoo' as const,
      findRecentEmptyWindowCoveringEnd: async () => null,
      fetchStockCandlesForPersistence: async (
        _symbol: string,
        _interval: string,
        start: number,
        end: number,
      ) => ({
        candles: [{ time: end - DAY_MS, open: 100, high: 102, low: 99, close: 101, volume: 10 }],
        provider: 'yahoo' as const,
        providers: ['yahoo' as const],
        coverageStart: start,
        coverageEnd: end,
        degraded: false,
        ...(carried ? { firstTradeTime } : {}),
      }),
      upsertCandles: async () => {
        writes.push('candles');
        return 1;
      },
      updateIngestionState: async () => {
        writes.push('state');
        return true;
      },
      updateFirstTradeTime: async (
        _db: unknown,
        venue: string,
        symbol: string,
        interval: string,
        time: number,
      ) => {
        writes.push(`first trade ${venue}:${symbol}:${interval} ${time}`);
      },
      updateTailCursor: async () => {},
      now: () => to,
      sleep: async () => {},
    } satisfies BackfillDependencyOverrides;
    await backfillSeries(
      {} as Parameters<typeof backfillSeries>[0],
      {
        venue: 'stocks',
        symbols: ['AAPL'],
        intervals: ['1d'],
        from: 0,
        to,
        sleepMs: 0,
        maxWindows: 1,
        tailOnly,
      },
      'AAPL',
      '1d',
      dependencies,
    );
    return writes;
  };
  const recorded = ['candles', 'state', `first trade stocks:AAPL:1d ${firstTradeTime}`];

  // The nightly sweep's bootstrap of a new series, then its tail window on an existing one.
  assert.deepEqual(await run(empty, true, true), recorded);
  const stored = { ...empty, oldestTime: to - 400 * DAY_MS, newestTime: to - 3 * DAY_MS };
  assert.deepEqual(await run(stored, true, true), recorded);
  // A manual run's history window below the stored minimum.
  assert.deepEqual(await run({ ...stored, newestTime: to }, false, true), recorded);
  // A response without the field records nothing.
  assert.deepEqual(await run(empty, true, false), ['candles', 'state']);
});

test('Yahoo empty suffixes cache only served coverage and resume behind cached pages', async () => {
  const to = Date.UTC(2026, 7, 7, 12);
  const state: IngestionState = {
    oldestTime: null,
    newestTime: null,
    tailCursor: null,
    tailProvider: null,
    tailContiguous: true,
    unavailableUntil: null,
  };
  const requests: Array<{ start: number; end: number }> = [];
  const emptyWindows: Array<{ start: number; end: number }> = [];
  let unavailableMarks = 0;
  const dependencies = {
    getIngestionState: async () => ({ ...state }),
    getStockProviderMode: () => 'yahoo' as const,
    findRecentEmptyWindowCoveringEnd: async (
      _db: unknown,
      _venue: unknown,
      _symbol: unknown,
      _interval: unknown,
      _provider: unknown,
      end: number,
    ) => {
      assert.equal(_provider, 'yahoo');
      return (
        emptyWindows
          .filter((window) => window.start <= end && window.end >= end)
          .sort((left, right) => left.start - right.start)[0] ?? null
      );
    },
    fetchStockCandlesForPersistence: async (
      _symbol: string,
      _interval: string,
      start: number,
      end: number,
    ) => {
      requests.push({ start, end });
      if (requests.length === 1) {
        return {
          candles: [],
          provider: 'yahoo' as const,
          coverageStart: end - 7 * DAY_MS,
          coverageEnd: end,
        };
      }
      return {
        candles: [{ time: end - MINUTE_MS, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }],
        provider: 'yahoo' as const,
        coverageStart: start,
        coverageEnd: end,
      };
    },
    logFetchWindow: async (
      _db: unknown,
      _venue: unknown,
      _symbol: unknown,
      _interval: unknown,
      _provider: unknown,
      start: number,
      end: number,
      bars: number,
    ) => {
      assert.equal(_provider, 'yahoo');
      assert.equal(bars, 0);
      emptyWindows.push({ start, end });
    },
    upsertCandles: async () => 1,
    updateIngestionState: async (
      _db: unknown,
      _venue: unknown,
      _symbol: unknown,
      _interval: unknown,
      oldestTime: number,
      newestTime: number,
    ) => {
      state.oldestTime = oldestTime;
      state.newestTime = newestTime;
    },
    markSeriesUnavailable: async () => {
      unavailableMarks += 1;
    },
    // Pin the clock to the window being backfilled. Provider retention is measured
    // backwards from "now", so leaving this to the real clock silently retires the
    // case: this fixture stopped exercising the resume path on 2026-08-17T05:59Z,
    // when the Yahoo 1m floor (now - 30d + 6h) overtook its start.
    now: () => to,
    sleep: async () => {},
  } satisfies BackfillDependencyOverrides;
  const args = {
    venue: 'stocks' as const,
    symbols: ['NO-TRADES'],
    intervals: ['1m' as const],
    from: 0,
    to,
    sleepMs: 0,
    maxWindows: 1,
    cacheUnsupported: true,
  };
  const fakeDb = {} as Parameters<typeof backfillSeries>[0];

  await backfillSeries(fakeDb, args, 'NO-TRADES', '1m', dependencies);
  assert.equal(requests.length, 1);
  assert.deepEqual(emptyWindows, [{ start: requests[0]!.end - 7 * DAY_MS, end: requests[0]!.end }]);
  assert.equal(unavailableMarks, 0, 'a page-budget boundary is not terminal exhaustion');

  await backfillSeries(fakeDb, args, 'NO-TRADES', '1m', dependencies);
  assert.equal(requests.length, 2, 'the cached suffix does not consume the next fetch budget');
  assert.equal(requests[1]!.end, emptyWindows[0]!.start - 1);
  assert.ok(state.oldestTime !== null, 'the next older page can populate the series');
  assert.equal(unavailableMarks, 0);
});

test('first-time no-data series persists a retry deadline and skips the next fetch', async () => {
  const state: IngestionState = {
    oldestTime: null,
    newestTime: null,
    tailCursor: null,
    tailProvider: null,
    tailContiguous: true,
    unavailableUntil: null,
  };
  let fetches = 0;
  let provider: 'yahoo' | 'alpaca' = 'yahoo';
  const dependencies = {
    getIngestionState: async () => ({ ...state }),
    getStockProviderMode: () => provider,
    findRecentEmptyWindowCoveringEnd: async () => null,
    fetchStockCandlesForPersistence: async (_symbol, _interval, start, end) => {
      fetches += 1;
      return {
        candles: [],
        provider,
        coverageStart: start,
        coverageEnd: end,
      };
    },
    logFetchWindow: async () => {},
    markSeriesUnavailable: async (
      _db: unknown,
      _venue: unknown,
      _symbol: unknown,
      _interval: unknown,
      provider: 'yahoo' | 'alpaca',
      unavailableUntil: number,
    ) => {
      state.tailProvider = provider;
      state.unavailableUntil = unavailableUntil;
    },
    sleep: async () => {},
  } satisfies BackfillDependencyOverrides;
  const args = {
    venue: 'stocks' as const,
    symbols: ['NO-DATA'],
    intervals: ['1d' as const],
    from: 0,
    to: Date.UTC(2026, 7, 7),
    sleepMs: 0,
    maxWindows: 1,
    cacheUnsupported: true,
  };
  const fakeDb = {} as Parameters<typeof backfillSeries>[0];

  await assert.rejects(
    backfillSeries(fakeDb, args, 'NO-DATA', '1d', dependencies),
    /No candles available/,
  );
  assert.ok(state.unavailableUntil! > Date.now());
  await assert.rejects(backfillSeries(fakeDb, args, 'NO-DATA', '1d', dependencies), /retry after/);
  assert.equal(fetches, 1, 'the cached unsupported series is not fetched again immediately');

  provider = 'alpaca';
  await assert.rejects(
    backfillSeries(fakeDb, args, 'NO-DATA', '1d', dependencies),
    /No candles available/,
  );
  assert.equal(fetches, 2, 'changing provider bypasses the prior provider retry marker');
});

test('explicit historical no-data ranges do not persist a series-wide marker', async () => {
  const state: IngestionState = {
    oldestTime: null,
    newestTime: null,
    tailCursor: null,
    tailProvider: null,
    tailContiguous: true,
    unavailableUntil: null,
  };
  let fetches = 0;
  let unavailableMarks = 0;
  const dependencies = {
    getIngestionState: async () => state,
    getStockProviderMode: () => 'yahoo' as const,
    findRecentEmptyWindowCoveringEnd: async () => null,
    fetchStockCandlesForPersistence: async (_symbol, _interval, start, end) => {
      fetches += 1;
      return {
        candles: [],
        provider: 'yahoo' as const,
        coverageStart: start,
        coverageEnd: end,
      };
    },
    logFetchWindow: async () => {},
    markSeriesUnavailable: async () => {
      unavailableMarks += 1;
    },
    sleep: async () => {},
  } satisfies BackfillDependencyOverrides;
  const args = {
    venue: 'stocks' as const,
    symbols: ['AAPL'],
    intervals: ['1d' as const],
    from: Date.UTC(1970, 0, 1),
    to: Date.UTC(1975, 0, 1),
    sleepMs: 0,
    maxWindows: 1,
    cacheUnsupported: false,
  };
  const fakeDb = {} as Parameters<typeof backfillSeries>[0];

  await assert.rejects(
    backfillSeries(fakeDb, args, 'AAPL', '1d', dependencies),
    /No candles available in the requested range/,
  );
  await assert.rejects(
    backfillSeries(fakeDb, args, 'AAPL', '1d', dependencies),
    /No candles available in the requested range/,
  );
  assert.equal(fetches, 2, 'a later run is not blocked by a historical-range marker');
  assert.equal(unavailableMarks, 0);
});

test('Yahoo retention jumps keep newest_time unchanged and mark the tail non-contiguous', async () => {
  const originalNow = Date.now;
  const alpacaNames = [
    'ALPACA_API_KEY',
    'ALPACA_API_KEY_ID',
    'ALPACA_SECRET_KEY',
    'ALPACA_API_SECRET_KEY',
  ] as const;
  const originalAlpaca = new Map(alpacaNames.map((name) => [name, process.env[name]]));
  alpacaNames.forEach((name) => delete process.env[name]);

  const to = Date.now();
  Date.now = () => to;
  const storedNewest = to - 90 * DAY_MS;
  const state: IngestionState = {
    oldestTime: storedNewest - DAY_MS,
    newestTime: storedNewest,
    tailCursor: null,
    tailProvider: null,
    tailContiguous: true,
    unavailableUntil: null,
  };
  let stateUpdates = 0;
  const requests: Array<{ start: number; end: number }> = [];
  const dependencies = {
    getIngestionState: async () => ({ ...state }),
    getStockProviderMode: () => 'yahoo' as const,
    fetchStockCandlesForPersistence: async (
      _symbol: string,
      _interval: string,
      start: number,
      end: number,
    ) => {
      requests.push({ start, end });
      return {
        candles: [{ time: end - MINUTE_MS, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }],
        provider: 'yahoo' as const,
        coverageStart: start,
        coverageEnd: end,
      };
    },
    upsertCandles: async () => 1,
    updateIngestionState: async (
      _db: unknown,
      _venue: unknown,
      _symbol: unknown,
      _interval: unknown,
      oldestTime: number,
      newestTime: number,
      coverageStart: number,
      coverageEnd: number,
      adjacencyMs: number,
    ) => {
      if (
        mergeConnectedState(state, oldestTime, newestTime, coverageStart, coverageEnd, adjacencyMs)
      ) {
        stateUpdates += 1;
        return true;
      }
      return false;
    },
    updateTailCursor: async (
      _db: unknown,
      _venue: unknown,
      _symbol: unknown,
      _interval: unknown,
      cursor: number,
      provider: 'yahoo' | 'alpaca',
      contiguous: boolean,
    ) => {
      state.tailCursor = cursor;
      state.tailProvider = provider;
      state.tailContiguous = contiguous;
    },
    sleep: async () => {},
  } satisfies BackfillDependencyOverrides;
  const args = {
    venue: 'stocks' as const,
    symbols: ['AAPL'],
    intervals: ['1m' as const],
    from: state.oldestTime!,
    to,
    sleepMs: 0,
    maxWindows: 1,
  };

  try {
    await backfillSeries(
      {} as Parameters<typeof backfillSeries>[0],
      args,
      'AAPL',
      '1m',
      dependencies,
    );
    assert.equal(stateUpdates, 0, 'a retention-skipped gap cannot advance candle bounds');
    assert.equal(state.newestTime, storedNewest);
    assert.equal(state.tailProvider, 'yahoo');
    assert.equal(state.tailContiguous, false);

    await backfillSeries(
      {} as Parameters<typeof backfillSeries>[0],
      args,
      'AAPL',
      '1m',
      dependencies,
    );
    assert.equal(requests.length, 2);
    assert.equal(
      requests[1]!.start,
      requests[0]!.start,
      'a non-contiguous cursor is retried from newest_time instead of skipped',
    );
  } finally {
    Date.now = originalNow;
    for (const name of alpacaNames) {
      const original = originalAlpaca.get(name);
      if (original === undefined) delete process.env[name];
      else process.env[name] = original;
    }
  }
});

test('retention-clamped Yahoo fallback never certifies contiguous Alpaca tail coverage', async () => {
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';

  const to = Date.now();
  const storedNewest = to - 35 * DAY_MS;
  const yahooCoverageStart = to - 30 * DAY_MS + 6 * 60 * 60 * 1000;
  const state: IngestionState = {
    oldestTime: storedNewest - DAY_MS,
    newestTime: storedNewest,
    tailCursor: null,
    tailProvider: null,
    tailContiguous: true,
    unavailableUntil: null,
  };
  const requests: Array<{ start: number; end: number }> = [];
  let stateUpdates = 0;
  const dependencies = {
    getIngestionState: async () => ({ ...state }),
    getStockProviderMode: () => 'alpaca' as const,
    fetchStockCandlesForPersistence: async (
      _symbol: string,
      _interval: string,
      start: number,
      end: number,
    ) => {
      requests.push({ start, end });
      const provider = requests.length === 1 ? ('yahoo' as const) : ('alpaca' as const);
      return {
        candles: [{ time: end - MINUTE_MS, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }],
        provider,
        coverageStart: provider === 'yahoo' ? yahooCoverageStart : start,
        coverageEnd: end,
      };
    },
    upsertCandles: async () => 1,
    updateIngestionState: async (
      _db: unknown,
      _venue: unknown,
      _symbol: unknown,
      _interval: unknown,
      oldestTime: number,
      newestTime: number,
      coverageStart: number,
      coverageEnd: number,
      adjacencyMs: number,
    ) => {
      const updated = mergeConnectedState(
        state,
        oldestTime,
        newestTime,
        coverageStart,
        coverageEnd,
        adjacencyMs,
      );
      if (updated) stateUpdates += 1;
      return updated;
    },
    updateTailCursor: async (
      _db: unknown,
      _venue: unknown,
      _symbol: unknown,
      _interval: unknown,
      cursor: number,
      provider: 'yahoo' | 'alpaca',
      contiguous: boolean,
    ) => {
      state.tailCursor = cursor;
      state.tailProvider = provider;
      state.tailContiguous = contiguous;
    },
    sleep: async () => {},
  } satisfies BackfillDependencyOverrides;
  const args = {
    venue: 'stocks' as const,
    symbols: ['AAPL'],
    intervals: ['1m' as const],
    from: state.oldestTime!,
    to,
    sleepMs: 0,
    maxWindows: 1,
  };
  const fakeDb = {} as Parameters<typeof backfillSeries>[0];

  try {
    await backfillSeries(fakeDb, args, 'AAPL', '1m', dependencies);
    assert.equal(requests.length, 1, 'fallback stops the configured-provider tail pass');
    assert.equal(stateUpdates, 0, 'a retention gap cannot advance newest_time');
    assert.equal(state.newestTime, storedNewest);
    assert.equal(state.tailProvider, 'yahoo', 'cursor records the provider actually used');
    assert.equal(state.tailContiguous, false);

    await backfillSeries(fakeDb, args, 'AAPL', '1m', dependencies);
    assert.equal(
      requests[1]!.start,
      requests[0]!.start,
      'Alpaca mode ignores the Yahoo fallback cursor on the next run',
    );
    assert.equal(stateUpdates, 1, 'full Alpaca recovery advances the candle bounds');
    assert.ok(state.newestTime! > storedNewest);
    assert.equal(state.tailProvider, 'alpaca');
    assert.equal(state.tailContiguous, true);
  } finally {
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('full-window Yahoo fallback advances bounds with Yahoo cursor provenance', async () => {
  const to = Date.now();
  const storedNewest = to - DAY_MS;
  const state: IngestionState = {
    oldestTime: storedNewest - DAY_MS,
    newestTime: storedNewest,
    tailCursor: null,
    tailProvider: null,
    tailContiguous: true,
    unavailableUntil: null,
  };
  let stateUpdates = 0;
  const dependencies = {
    getIngestionState: async () => ({ ...state }),
    getStockProviderMode: () => 'alpaca' as const,
    fetchStockCandlesForPersistence: async (
      _symbol: string,
      _interval: string,
      start: number,
      end: number,
    ) => ({
      candles: [{ time: end - MINUTE_MS, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }],
      provider: 'yahoo' as const,
      coverageStart: start,
      coverageEnd: end,
    }),
    upsertCandles: async () => 1,
    updateIngestionState: async (
      _db: unknown,
      _venue: unknown,
      _symbol: unknown,
      _interval: unknown,
      oldestTime: number,
      newestTime: number,
      coverageStart: number,
      coverageEnd: number,
      adjacencyMs: number,
    ) => {
      const updated = mergeConnectedState(
        state,
        oldestTime,
        newestTime,
        coverageStart,
        coverageEnd,
        adjacencyMs,
      );
      if (updated) stateUpdates += 1;
      return updated;
    },
    updateTailCursor: async (
      _db: unknown,
      _venue: unknown,
      _symbol: unknown,
      _interval: unknown,
      cursor: number,
      provider: 'yahoo' | 'alpaca',
      contiguous: boolean,
    ) => {
      state.tailCursor = cursor;
      state.tailProvider = provider;
      state.tailContiguous = contiguous;
    },
    sleep: async () => {},
  } satisfies BackfillDependencyOverrides;
  const args = {
    venue: 'stocks' as const,
    symbols: ['AAPL'],
    intervals: ['1m' as const],
    from: state.oldestTime!,
    to,
    sleepMs: 0,
    maxWindows: 1,
  };

  await backfillSeries(
    {} as Parameters<typeof backfillSeries>[0],
    args,
    'AAPL',
    '1m',
    dependencies,
  );
  assert.equal(stateUpdates, 1);
  assert.ok(state.newestTime! > storedNewest);
  assert.equal(state.tailProvider, 'yahoo');
  assert.equal(state.tailContiguous, true);
});

// Friday 2026-10-16 as the nightly sweep met it in production: the run started 23:46Z and
// reached MSFT at 00:40Z, after Yahoo stopped serving a valid row for the session that had just
// closed and before it restated the day. The sweep logged "done, 0 rows written" for MSFT, and
// the scanner showed Thursday's close until something else refreshed the series.
const SWEEP = {
  wed: Date.parse('2026-10-14T13:30:00Z'),
  thu: Date.parse('2026-10-15T13:30:00Z'),
  fri: Date.parse('2026-10-16T13:30:00Z'),
  friClose: Date.parse('2026-10-16T20:00:00Z'),
  previousRunStart: Date.parse('2026-10-15T23:43:52Z'),
  runStart: Date.parse('2026-10-16T23:46:35Z'),
};

type Ohlcv = [open: number, high: number, low: number, close: number, volume: number];
interface SweepScenario {
  now: number;
  /** Yahoo's daily rows by session-open key; null is Yahoo's all-null placeholder. */
  yahoo: Array<[time: number, values: Ohlcv | null]>;
  /** Alpaca SIP `1Day` bars by session-open key. */
  sip: Array<[time: number, values: Ohlcv]>;
}

const NEW_YORK_DAILY_LABEL_OFFSET_MS = 9.5 * 60 * 60 * 1000;

const withSweepProviders = async (
  scenario: SweepScenario,
  run: (requests: URL[]) => Promise<void>,
): Promise<void> => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  Date.now = () => scenario.now;
  const requests: URL[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const column = (index: number) =>
    scenario.yahoo.map(([, values]) => (values === null ? null : values[index]));
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    requests.push(url);
    if (url.hostname === 'api.alpaca.markets') {
      return json(
        ['2026-10-14', '2026-10-15', '2026-10-16'].map((date) => ({
          date,
          open: '09:30',
          close: '16:00',
        })),
      );
    }
    if (url.hostname === 'data.alpaca.markets') {
      assert.equal(url.searchParams.get('timeframe'), '1Day');
      return json({
        bars: scenario.sip.map(([time, [o, h, l, c, v]]) => ({
          t: new Date(time - NEW_YORK_DAILY_LABEL_OFFSET_MS).toISOString(),
          o,
          h,
          l,
          c,
          v,
        })),
        next_page_token: null,
      });
    }
    assert.equal(url.hostname, 'query2.finance.yahoo.com');
    assert.equal(url.searchParams.get('interval'), '1d');
    return json({
      chart: {
        result: [
          {
            meta: {
              exchangeTimezoneName: 'America/New_York',
              regularMarketTime: SWEEP.friClose / 1000,
              currentTradingPeriod: {
                regular: { start: SWEEP.fri / 1000, end: SWEEP.friClose / 1000 },
              },
            },
            timestamp: scenario.yahoo.map(([time]) => time / 1000),
            indicators: {
              quote: [
                {
                  open: column(0),
                  high: column(1),
                  low: column(2),
                  close: column(3),
                  volume: column(4),
                },
              ],
            },
          },
        ],
        error: null,
      },
    });
  }) as typeof fetch;
  try {
    await run(requests);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
};

/** Runs one tail-only sweep series with the real provider fetch and provider mode. */
const runSweepSeries = async (state: IngestionState) => {
  const upserted: Array<{ time: number; close: number; sourceProvider?: string }> = [];
  const cursors: Array<{ cursor: number; provider: string }> = [];
  await backfillSeries(
    {} as Parameters<typeof backfillSeries>[0],
    {
      venue: 'stocks',
      symbols: ['MSFT'],
      intervals: ['1d'],
      from: 0,
      to: SWEEP.runStart,
      sleepMs: 0,
      maxWindows: 1,
      tailOnly: true,
    },
    'MSFT',
    '1d',
    {
      getIngestionState: async () => ({ ...state }),
      upsertCandles: async (_db, _venue, _symbol, _interval, candles) => {
        upserted.push(...candles);
        return candles.length;
      },
      updateIngestionState: async () => true,
      updateTailCursor: async (_db, _venue, _symbol, _interval, cursor, provider) => {
        cursors.push({ cursor, provider });
      },
      sleep: async () => {},
    },
  );
  return { upserted, cursors };
};

const sweepState = (): IngestionState => ({
  oldestTime: SWEEP.wed - 500 * DAY_MS,
  newestTime: SWEEP.thu,
  tailCursor: SWEEP.previousRunStart,
  tailProvider: 'yahoo',
  tailContiguous: true,
  unavailableUntil: null,
});

test('the nightly sweep persists the just-closed session from SIP when Yahoo has no row for it', async () => {
  await withSweepProviders(
    {
      now: Date.parse('2026-10-17T00:40:52Z'),
      yahoo: [
        [SWEEP.wed, [527.5, 536.2, 525.1, 533.69, 22_324_300]],
        [SWEEP.thu, [534.1, 541.3, 532.4, 539.44, 24_151_200]],
        [SWEEP.fri, null],
      ],
      sip: [
        [SWEEP.thu, [534.1, 541.3, 532.4, 539.44, 24_160_871]],
        [SWEEP.fri, [538.2, 543.82, 527.6, 529.05, 24_811_402]],
      ],
    },
    async (requests) => {
      const { upserted, cursors } = await runSweepSeries(sweepState());

      const friday = upserted.find((candle) => candle.time === SWEEP.fri);
      assert.ok(friday, 'the session Yahoo blanked is still persisted');
      assert.equal(friday.sourceProvider, 'alpaca_sip');
      assert.equal(friday.close, 529.05);
      assert.ok(requests.some((url) => url.hostname === 'data.alpaca.markets'));

      // The persistence merge reports Yahoo at the live edge, which is also what the stored
      // cursor says, so the run resumes from the cursor instead of re-reading from newest_time.
      const yahoo = requests.find((url) => url.hostname === 'query2.finance.yahoo.com')!;
      assert.equal(
        Number(yahoo.searchParams.get('period1')),
        Math.floor((SWEEP.previousRunStart - DAY_MS) / 1000),
      );
      assert.deepEqual(cursors, [{ cursor: SWEEP.runStart, provider: 'yahoo' }]);
    },
  );
});

test("the nightly sweep keeps Yahoo's row for a session SIP does not have yet", async () => {
  await withSweepProviders(
    {
      now: Date.parse('2026-10-16T23:58:00Z'),
      yahoo: [
        [SWEEP.wed, [527.5, 536.2, 525.1, 533.69, 22_324_300]],
        [SWEEP.thu, [534.1, 541.3, 532.4, 539.44, 24_151_200]],
        [SWEEP.fri, [538.2, 543.82, 527.6, 529.05, 24_815_100]],
      ],
      sip: [[SWEEP.thu, [534.1, 541.3, 532.4, 539.44, 24_160_871]]],
    },
    async () => {
      const { upserted } = await runSweepSeries(sweepState());
      const friday = upserted.find((candle) => candle.time === SWEEP.fri);
      assert.ok(friday, "Yahoo's valid row is not discarded for want of a SIP bar");
      assert.equal(friday.sourceProvider, 'yahoo');
      assert.equal(friday.close, 529.05);
    },
  );
});

test('the nightly sweep honours an unavailable marker written for the provider it will use', async () => {
  await withSweepProviders(
    { now: Date.parse('2026-10-17T00:40:52Z'), yahoo: [], sip: [] },
    async (requests) => {
      await assert.rejects(
        runSweepSeries({ ...sweepState(), unavailableUntil: Date.parse('2026-10-17T06:00:00Z') }),
        (error: unknown) =>
          error instanceof SeriesBackfillError && /Series is unavailable/.test(error.message),
      );
      assert.equal(requests.length, 0, 'a marked series costs no provider request');
    },
  );
});

// A tail window that ends inside the SIP delay is answered by the persistence merge, which
// reports Yahoo. Comparing it with the credentialed mode ('alpaca') stopped the catch-up one
// window short of `to`, and the next run restarted from newest_time.
test('a tail window ending inside the SIP delay does not stop the catch-up', async () => {
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  const now = Date.parse('2026-10-16T19:00:00Z');
  const windowSpan = 9_000 * MINUTE_MS;
  const newestTime = now - windowSpan - 5 * MINUTE_MS;
  const requests: Array<{ start: number; end: number }> = [];
  try {
    await backfillSeries(
      {} as Parameters<typeof backfillSeries>[0],
      {
        venue: 'stocks',
        symbols: ['AAPL'],
        intervals: ['1m'],
        from: 0,
        to: now,
        sleepMs: 0,
        maxWindows: 5,
        tailOnly: true,
      },
      'AAPL',
      '1m',
      {
        now: () => now,
        getIngestionState: async () => ({
          oldestTime: newestTime - DAY_MS,
          newestTime,
          tailCursor: null,
          tailProvider: null,
          tailContiguous: true,
          unavailableUntil: null,
        }),
        fetchStockCandlesForPersistence: async (_symbol, _interval, start, end) => {
          requests.push({ start, end });
          return {
            candles: [
              { time: end - MINUTE_MS, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
            ],
            // What the real fetch reports: SIP for a settled window, Yahoo at the live edge.
            provider: end <= now - 16 * MINUTE_MS ? ('alpaca' as const) : ('yahoo' as const),
            providers: ['yahoo' as const],
            coverageStart: start,
            coverageEnd: end,
            degraded: false,
          };
        },
        upsertCandles: async () => 1,
        updateIngestionState: async () => true,
        updateTailCursor: async () => {},
        sleep: async () => {},
      },
    );
    assert.equal(requests.length, 2);
    assert.equal(requests[1]!.end, now, 'the catch-up reaches `to`');
  } finally {
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});
