import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  SCANNER_ALGO_VERSION,
  isNewYorkSessionOpenKey,
  type Candle,
} from '../../../packages/scanner-core/src/index.ts';
import { computeSeriesMetrics } from '../src/metrics.ts';
import { SnapshotCalculationPool } from '../src/snapshot-calculation-pool.ts';
import { drainSnapshotQueue } from '../src/snapshot-worker.ts';
import { clearTrendlineSettingsCache } from '../src/trendline-settings.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

const candleRows = (symbol: string, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    symbol,
    time: Date.UTC(2024, 0, 1) + index * DAY_MS,
    open: 100 + index,
    high: 101 + index,
    low: 99 + index,
    close: 100.5 + index,
    volume: 1_000 + index,
  }));

/** The highest high and lowest low of `candleRows(symbol, count)`: the fake's whole daily series. */
const candleRowsAllTime = (count: number) => {
  const rows = candleRows('', count);
  return {
    high: Math.max(...rows.map((row) => row.high)),
    low: Math.min(...rows.map((row) => row.low)),
  };
};

interface Recorded {
  claims: number;
  upserted: Array<Record<string, unknown>>;
  completed: string[];
  deleted: string[];
  /** `symbol|interval` of every deleted row, which `deleted` alone cannot tell apart. */
  deletedKeys: string[];
  released: string[];
  releaseErrors: string[];
  failNextTail: boolean;
  /** The text of every statement the worker sent. */
  statements: string[];
  tailLimits: Array<number | null>;
  earningsReads: string[][];
  firstDailyReads: string[][];
  markerReads: string[][];
  /**
   * The lake's listing-inception marker per symbol. A symbol without an entry answers a marker at
   * its first daily candle (its listing), unless `unmarked` is set, when it answers none.
   */
  inceptionMarkers: Record<string, { first_trade_time: number | null; history_start_time: number | null }>;
  unmarked: boolean;
  /** `symbol@before` of every probe for weekly and monthly bars with volume before a daily start. */
  periodBarReads: string[][];
  /** Each symbol's first weekly and monthly bars with volume; the probe returns those before its bound. */
  tradedPeriodBars: Record<string, { week_time: number | null; month_time: number | null }>;
  /** Each symbol's stored daily answer; a symbol without one has no row or a row before the key. */
  storedListingAnswers: Record<string, { from_listing: number; waits: boolean }>;
  sourceRevision: number;
  advanceSourceRevisionOnRead: boolean;
}

const fakeDb = (
  queue: Array<{ venue: string; symbol: string; interval: string }>,
  bars: Record<string, number>,
  // A set without an interval stands for the claimed series' own interval; a `2h` set is registered
  // for the derived rows only.
  trendlineSets: Array<{ signature: string; options: Record<string, number>; interval?: string }> = [],
  candlesBySymbol: Record<string, Candle[]> = {},
  usSessionSymbols?: string[],
  earningsTimes: Record<string, number> = {},
  firstDailyTimes: Record<string, number> = {},
) => {
  clearTrendlineSettingsCache();
  const recorded: Recorded = {
    claims: 0,
    upserted: [],
    completed: [],
    deleted: [],
    deletedKeys: [],
    released: [],
    releaseErrors: [],
    failNextTail: false,
    statements: [],
    tailLimits: [],
    earningsReads: [],
    firstDailyReads: [],
    markerReads: [],
    inceptionMarkers: {},
    unmarked: false,
    periodBarReads: [],
    tradedPeriodBars: {},
    storedListingAnswers: {},
    sourceRevision: 7,
    advanceSourceRevisionOnRead: false,
  };
  const db = {
    recorded,
    query: async (text: string, params: unknown[] = []) => {
      recorded.statements.push(text);
      // Match the claim by its `skip locked` subquery: the release statement also updates this
      // table, and a looser match would route it here.
      if (text.includes('for update skip locked')) {
        recorded.claims += 1;
        const claimed = recorded.claims === 1 ? queue : [];
        return { rows: claimed, rowCount: claimed.length };
      }
      if (text.includes('market_candle_revisions')) return { rows: [{ revision: 42 }] };
      if (text.includes('from public.market_series_revisions')) {
        return {
          rows: (params[1] as string[]).map((symbol) => ({
            symbol,
            revision: recorded.sourceRevision,
          })),
        };
      }
      if (text.includes('from public.scanner_trendline_settings')) {
        const registered = trendlineSets.filter((set) =>
          set.interval === undefined ? params[1] !== '2h' : set.interval === params[1],
        );
        return { rows: registered, rowCount: registered.length };
      }
      if (text.includes('from public.symbol_directory')) {
        return { rows: (usSessionSymbols ?? (params[0] as string[])).map((symbol) => ({ symbol })) };
      }
      if (text.includes('from public.scanner_fundamentals')) {
        const symbols = params[0] as string[];
        recorded.earningsReads.push(symbols);
        return {
          rows: symbols.flatMap((symbol) =>
            earningsTimes[symbol] === undefined
              ? []
              : [{ symbol, earnings_date: String(earningsTimes[symbol]) }],
          ),
        };
      }
      if (text.includes('as from_listing')) {
        return {
          rows: (params[1] as string[]).flatMap((symbol) => {
            const stored = recorded.storedListingAnswers[symbol];
            return stored ? [{ symbol, ...stored }] : [];
          }),
        };
      }
      if (text.includes('as week_time')) {
        const symbols = params[1] as string[];
        const befores = params[2] as number[];
        recorded.periodBarReads.push(symbols.map((symbol, index) => `${symbol}@${befores[index]}`));
        return {
          rows: symbols.flatMap((symbol, index) => {
            const bars = recorded.tradedPeriodBars[symbol];
            const before = (time: number | null) => (time !== null && time < befores[index] ? time : null);
            const row = bars && { symbol, week_time: before(bars.week_time), month_time: before(bars.month_time) };
            return row && (row.week_time !== null || row.month_time !== null) ? [row] : [];
          }),
        };
      }
      // Before the tail branch: this read is a lateral join too.
      if (text.includes('first_daily_time')) {
        const symbols = params[1] as string[];
        recorded.firstDailyReads.push(symbols);
        return {
          rows: symbols.flatMap((symbol) =>
            firstDailyTimes[symbol] === undefined
              ? []
              : [{ symbol, first_daily_time: String(firstDailyTimes[symbol]) }],
          ),
        };
      }
      if (text.includes('select symbol, first_trade_time, history_start_time')) {
        const symbols = params[1] as string[];
        recorded.markerReads.push(symbols);
        return {
          rows: symbols.flatMap((symbol) => {
            const firstDaily =
              firstDailyTimes[symbol] ??
              candlesBySymbol[symbol]?.[0]?.time ??
              candleRows(symbol, bars[symbol] ?? 0)[0]?.time;
            const marker =
              recorded.inceptionMarkers[symbol] ??
              (recorded.unmarked || firstDaily === undefined
                ? undefined
                : { first_trade_time: firstDaily, history_start_time: null });
            return marker ? [{ symbol, ...marker }] : [];
          }),
        };
      }
      if (text.includes('cross join lateral')) {
        recorded.tailLimits.push(params[3] as number | null);
        if (recorded.advanceSourceRevisionOnRead) recorded.sourceRevision += 1;
        if (recorded.failNextTail) {
          recorded.failNextTail = false;
          throw new Error('candle read failed');
        }
        const symbols = params[1] as string[];
        return {
          rows: symbols.flatMap((symbol) =>
            candlesBySymbol[symbol]?.map((candle) => ({ symbol, ...candle })) ??
            candleRows(symbol, bars[symbol] ?? 0),
          ),
        };
      }
      if (text.includes('insert into public.scanner_metrics')) {
        const symbols = params[1] as string[];
        symbols.forEach((symbol, index) => {
          recorded.upserted.push({
            symbol,
            asOf: (params[3] as number[])[index],
            algoVersion: (params[4] as string[])[index],
            candleRevision: (params[5] as number[])[index],
            bars: (params[6] as number[])[index],
            interval: (params[2] as string[])[index],
            values: JSON.parse((params[12] as string[])[index]),
            previousValues: JSON.parse((params[13] as string[])[index]),
            sourceRevision: (params[14] as number[])[index],
          });
        });
        return { rows: [], rowCount: symbols.length };
      }
      if (text.includes('delete from public.scanner_metrics')) {
        recorded.deleted.push(...(params[1] as string[]));
        recorded.deletedKeys.push(
          ...(params[1] as string[]).map((symbol, index) => `${symbol}|${(params[2] as string[])[index]}`),
        );
        return { rows: [], rowCount: (params[1] as string[]).length };
      }
      if (text.includes('delete from public.scanner_refresh_queue')) {
        recorded.completed.push(...(params[1] as string[]));
        return { rows: [], rowCount: 0 };
      }
      if (text.includes('set locked_until = null')) {
        recorded.released.push(...(params[1] as string[]));
        recorded.releaseErrors.push(params[3] as string);
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  return db as typeof db & { query: (text: string, params?: unknown[]) => Promise<unknown> };
};

const OPTIONS = {
  intervals: ['1d'],
  bars: 1_000,
  batchSize: 200,
  concurrency: 4,
  idlePollMs: 0,
  leaseMs: 120_000,
};

test('a failed read retains its claim until every sibling read settles', async () => {
  const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '1d' }], { AAPL: 300 });
  db.recorded.failNextTail = true;
  const query = db.query.bind(db);
  let finishSibling!: () => void;
  let siblingStarted!: () => void;
  const started = new Promise<void>((resolve) => { siblingStarted = resolve; });
  const pendingSibling = new Promise<void>((resolve) => { finishSibling = resolve; });
  db.query = async (text: string, params: unknown[] = []) => {
    if (text.includes('select symbol, first_trade_time, history_start_time')) {
      siblingStarted();
      await pendingSibling;
    }
    return query(text, params);
  };
  let finished = false;
  const drain = drainSnapshotQueue(db as never, OPTIONS).then((summary) => {
    finished = true;
    return summary;
  });
  await started;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(finished, false);
  assert.deepEqual(db.recorded.released, [], 'unfinished SQL still belongs to the current claim');
  assert.equal(db.recorded.claims, 1);
  finishSibling();
  const summary = await drain;
  assert.equal(summary.failed, 1);
  assert.deepEqual(db.recorded.released, ['AAPL']);
  assert.deepEqual(db.recorded.completed, []);
});

test('an empty queue does no work at all', async () => {
  const db = fakeDb([], {});
  db.recorded.claims = 1; // force the claim to return nothing
  const summary = await drainSnapshotQueue(db as never, OPTIONS);
  assert.deepEqual(summary, { claimed: 0, written: 0, removed: 0, failed: 0 });
});

test('cancellation releases claimed units without loading histories for unstarted work', async () => {
  const queue = Array.from({ length: 150 }, (_, index) => ({
    venue: 'stocks',
    symbol: `STOCK${index}`,
    interval: '1d',
  }));
  const db = fakeDb(queue, Object.fromEntries(queue.map((entry) => [entry.symbol, 2])));
  const controller = new AbortController();
  let calculations = 0;
  // Three 50-symbol units, two at a time. Each calculation hangs until the abort, which fires
  // once both running units are inside one.
  const summary = await drainSnapshotQueue(
    db as never,
    { ...OPTIONS, concurrency: 2 },
    () =>
      new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener('abort', () => reject(new Error('pool is stopped')), {
          once: true,
        });
        calculations += 1;
        if (calculations === 2) controller.abort(new Error('stopped'));
      }),
    controller.signal,
  );
  assert.equal(calculations, 2);
  assert.equal(
    db.recorded.tailLimits.length,
    2,
    'the third unit must not load its history after stop',
  );
  assert.equal(summary.failed, 150);
  assert.equal(db.recorded.released.length, 150);
  // An interrupted batch did not fail; its note must not read like an error from the calculation.
  assert.deepEqual([...new Set(db.recorded.releaseErrors)], ['released: snapshot worker stopped']);
  assert.deepEqual(db.recorded.completed, []);
  assert.deepEqual(db.recorded.upserted, []);
});

test('rows written through calculation threads equal the inline rows', async () => {
  // One unit per interval, each on the path that needs a value resolved on the main thread: the
  // daily extremes and registered sets, the hourly session listing, the weekly first daily bar.
  const weekly = Array.from({ length: 120 }, (_, index) => ({
    time: Date.parse('2024-01-01T05:00:00Z') + index * 7 * DAY_MS,
    open: 100 + index,
    high: 101 + index * 2,
    low: 99 + index,
    close: 100.5 + index,
    volume: 1_000 + index,
  }));
  const hourly = [
    [10, 12], [12, 14], [14, 12], [12, 10],
  ].map(([open, close], hour) => ({
    time: Date.parse('2026-09-24T13:30:00Z') + hour * 60 * 60_000,
    open,
    close,
    high: 16,
    low: 4,
    volume: 100,
  }));
  const drain = async (pool?: SnapshotCalculationPool) => {
    const db = fakeDb(
      [
        { venue: 'stocks', symbol: 'AAPL', interval: '1d' },
        { venue: 'indices', symbol: '^GSPC', interval: '1d' },
        { venue: 'stocks', symbol: 'HOURLY', interval: '1h' },
        { venue: 'stocks', symbol: 'WEEKLY', interval: '1w' },
      ],
      { AAPL: 2_000, '^GSPC': 300 },
      [
        { signature: '', options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS } },
        {
          signature: '@7:750:3:3:0.35:0:0',
          options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS, pivotBars: 7 },
        },
      ],
      { HOURLY: hourly, WEEKLY: weekly },
      undefined,
      {
        AAPL: Date.UTC(2024, 0, 1) + 280 * DAY_MS + 21 * 60 * 60 * 1000,
        WEEKLY: Date.parse('2025-07-30T20:33:00Z'),
      },
      { WEEKLY: Date.parse('2024-01-03T14:30:00Z') },
    );
    const summary = await drainSnapshotQueue(
      db as never,
      { ...OPTIONS, intervals: ['1d', '1h', '1w'] },
      pool ? (request) => pool.calculate(request) : undefined,
    );
    const rows = [...db.recorded.upserted].sort((left, right) =>
      `${left.symbol}|${left.interval}`.localeCompare(`${right.symbol}|${right.interval}`),
    );
    return { summary, rows };
  };
  const inline = await drain();
  const pool = new SnapshotCalculationPool(2, OPTIONS.concurrency);
  try {
    const pooled = await drain(pool);
    // Four series, five rows: the hourly stock's job also writes its derived `2h` row.
    assert.deepEqual(pooled.summary, { claimed: 4, written: 5, removed: 0, failed: 0 });
    assert.deepEqual(pooled.rows, inline.rows);
  } finally {
    await pool.close();
  }
  const byRow = Object.fromEntries(
    inline.rows.map((row) => [`${row.symbol}|${row.interval}`, row.values]),
  );
  const values = byRow as Record<string, Record<string, number>>;
  assert.equal(values['AAPL|1d']['ATLOK@7:750:3:3:0.35:0:0'], 1);
  assert.equal(typeof values['AAPL|1d']['VWAP@E'], 'number');
  assert.equal(values['HOURLY|1h']['Candle.Ready|240'], 1);
  // 09:30 and 11:30 New York: two hourly bars each, the last closing at 10.
  assert.equal(values['HOURLY|2h'].close, 10);
  assert.equal(values['HOURLY|2h'].volume, 200);
  assert.equal(values['HOURLY|2h']['Candle.Ready|240'], undefined);
  assert.equal(typeof values['WEEKLY|1w']['VWAP@100Y'], 'number');
});

test('a drained series is written once and leaves the queue', async () => {
  const db = fakeDb(
    [
      { venue: 'stocks', symbol: 'AAPL', interval: '1d' },
      { venue: 'stocks', symbol: 'MSFT', interval: '1d' },
    ],
    { AAPL: 300, MSFT: 300 },
  );
  const summary = await drainSnapshotQueue(db as never, OPTIONS);
  assert.equal(summary.claimed, 2);
  assert.equal(summary.written, 2, 'counts must survive concurrent workers');
  assert.deepEqual(db.recorded.completed.sort(), ['AAPL', 'MSFT']);
  assert.deepEqual(db.recorded.released, []);
});

test('units compute concurrently but write one at a time', async () => {
  // Three 50-symbol units. Overlapping upserts can commit out of `updated_at` order, which the
  // scanner's base-row cache cannot see; only the writes are serialized, not the reads.
  const symbols = Array.from({ length: 120 }, (_, index) => `S${String(index).padStart(3, '0')}`);
  const db = fakeDb(
    symbols.map((symbol) => ({ venue: 'stocks', symbol, interval: '1d' })),
    Object.fromEntries(symbols.map((symbol) => [symbol, 300])),
  );
  const inner = db.query;
  let reading = 0;
  let maxReading = 0;
  let writing = 0;
  let maxWriting = 0;
  db.query = async (text: string, params: unknown[] = []) => {
    const isWrite = text.includes('insert into public.scanner_metrics');
    const isRead = text.includes('cross join lateral') && !text.includes('first_daily_time');
    if (isWrite) maxWriting = Math.max(maxWriting, ++writing);
    if (isRead) maxReading = Math.max(maxReading, ++reading);
    try {
      await new Promise((resolve) => setTimeout(resolve, isWrite || isRead ? 20 : 0));
      return await inner(text, params);
    } finally {
      if (isWrite) writing -= 1;
      if (isRead) reading -= 1;
    }
  };

  const summary = await drainSnapshotQueue(db as never, OPTIONS);
  assert.equal(summary.written, symbols.length);
  assert.equal(maxWriting, 1, 'no two upserts overlap');
  assert.ok(maxReading > 1, `candle reads still overlap (${maxReading})`);
});

test('each row is stamped with the version and the revision it was computed from', async () => {
  const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '1d' }], { AAPL: 300 });
  await drainSnapshotQueue(db as never, OPTIONS);
  const [row] = db.recorded.upserted;
  assert.ok(row);
  assert.equal(row.algoVersion, SCANNER_ALGO_VERSION);
  // Without this a restatement of old history would look identical to a current snapshot.
  assert.equal(row.candleRevision, 42);
  assert.equal(row.bars, 300);
});

test('hourly stock snapshots carry distinct session-aligned two-hour and four-hour pattern flags', async () => {
  const source: Candle[] = [
    [10, 12], [12, 14], [14, 12], [12, 10],
  ].map(([open, close], hour) => ({
    time: Date.parse('2026-09-24T13:30:00Z') + hour * 60 * 60_000,
    open,
    close,
    high: 16,
    low: 4,
    volume: 100,
  }));
  const db = fakeDb(
    [{ venue: 'stocks', symbol: 'AAPL', interval: '1h' }],
    {},
    [],
    { AAPL: source },
  );
  await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1h'] });
  const values = db.recorded.upserted[0].values as Record<string, number>;
  assert.equal(values['Candle.Doji'], 0);
  assert.equal(values['Candle.Doji|120'], 0);
  assert.equal(values['Candle.Doji|240'], 1);
  assert.equal(values['Candle.Ready|120'], 1);
  assert.equal(values['Candle.Ready|240'], 1);
  assert.ok((db.recorded.tailLimits[0] ?? 0) >= OPTIONS.bars * 4 + 4);
});

test('stock rows carry anchored VWAPs, with Earnings read once per batch', async () => {
  const db = fakeDb(
    [
      { venue: 'stocks', symbol: 'AAPL', interval: '1d' },
      { venue: 'stocks', symbol: 'MSFT', interval: '1d' },
    ],
    { AAPL: 300, MSFT: 300 },
    [],
    {},
    undefined,
    // The fixture's bars are daily from 2024-01-01; a release on the 280th bar's date.
    { AAPL: Date.UTC(2024, 0, 1) + 280 * DAY_MS + 21 * 60 * 60 * 1000 },
  );
  await drainSnapshotQueue(db as never, OPTIONS);
  assert.deepEqual(db.recorded.earningsReads, [['AAPL', 'MSFT']]);
  const bySymbol = Object.fromEntries(
    db.recorded.upserted.map((row) => [row.symbol, row] as const),
  );
  const apple = bySymbol.AAPL as {
    values: Record<string, number>;
    previousValues: Record<string, number>;
  };
  const microsoft = bySymbol.MSFT as typeof apple;
  for (const row of [apple, microsoft]) {
    assert.equal(row.values.VWAPOK, 1);
    // The daily read is the whole history, so every calendar anchor is written, both bars.
    for (const key of ['VWAP@W', 'VWAP@Y', 'VWAP@100Y', 'VWAP.sd@Y', 'VWAP.sd']) {
      assert.equal(typeof row.values[key], 'number', key);
      assert.equal(typeof row.previousValues[key], 'number', `${key}[1]`);
    }
    // The bare Session average is still the base metrics' own key.
    assert.equal(typeof row.values.VWAP, 'number');
  }
  assert.equal(typeof apple.values['VWAP@E'], 'number');
  assert.equal(typeof apple.previousValues['VWAP@E'], 'number');
  assert.equal(microsoft.values['VWAP@E'], undefined, 'no known release, no Earnings period');
});

test('index rows never read earnings dates', async () => {
  const db = fakeDb([{ venue: 'indices', symbol: '^GSPC', interval: '1d' }], { '^GSPC': 300 });
  await drainSnapshotQueue(db as never, OPTIONS);
  assert.deepEqual(db.recorded.earningsReads, []);
  const values = db.recorded.upserted[0].values as Record<string, number>;
  assert.equal(values.VWAPOK, 1);
  assert.equal(values['VWAP@E'], undefined);
});

test('an intraday tail does not count as the whole history', async () => {
  // 100 hourly bars are fewer than the read asked for, but hourly history is capped by the
  // provider, so the first stored bar is not the listing's and a Year cannot start there.
  const hourly = Array.from({ length: 100 }, (_, index) => ({
    time: Date.parse('2026-09-01T13:30:00Z') + index * 60 * 60_000,
    open: 100 + index,
    high: 101 + index,
    low: 99 + index,
    close: 100.5 + index,
    volume: 1_000,
  }));
  const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '1h' }], {}, [], {
    AAPL: hourly,
  });
  await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1h'] });
  const values = db.recorded.upserted[0].values as Record<string, number>;
  assert.equal(values.VWAPOK, 1);
  assert.equal(values['VWAP@Y'], undefined);
  assert.equal(values['VWAP@M'], undefined);
  assert.equal(typeof values['VWAP.sd'], 'number', 'the latest session starts inside the tail');
});

/** Monday bars keyed at 00:00 New York, as the lake stores 1w, from Monday 2024-01-01. */
const weeklyRows = (count: number, firstMonday = Date.parse('2024-01-01T05:00:00Z')): Candle[] =>
  Array.from({ length: count }, (_, index) => ({
    time: firstMonday + index * 7 * DAY_MS,
    open: 100 + index,
    high: 101 + index,
    low: 99 + index,
    close: 100.5 + index,
    volume: 1_000,
  }));

const drainWeekly = async (
  weekly: Candle[],
  firstDailyTimes: Record<string, number>,
  interval = '1w',
) => {
  const db = fakeDb(
    [{ venue: 'stocks', symbol: 'AAPL', interval }],
    {},
    [],
    { AAPL: weekly },
    undefined,
    {},
    firstDailyTimes,
  );
  await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: [interval] });
  return { db, values: db.recorded.upserted[0].values as Record<string, number> };
};

test('a weekly tail is the whole history only when it reaches the first daily bar', async () => {
  // A listing on Wednesday 2024-01-03: its first week is the tail's first bar, so every calendar
  // period of that history starts there, as Pine starts them on the first bar.
  const listing = await drainWeekly(weeklyRows(120), { AAPL: Date.parse('2024-01-03T14:30:00Z') });
  assert.deepEqual(listing.db.recorded.firstDailyReads, [['AAPL']]);
  assert.equal(typeof listing.values['VWAP@100Y'], 'number');
  assert.equal(typeof listing.values['VWAP@10Y'], 'number');

  // AAPL on the local lake: 1w backfilled from 2016, 1d from 1980. Fewer bars than the read asked
  // for is not the listing, so a Century or Decade that opened before the tail is left out, while
  // a Year that opened inside it is still written.
  const backfilled = await drainWeekly(weeklyRows(120), {
    AAPL: Date.parse('1980-12-12T14:30:00Z'),
  });
  assert.equal(backfilled.values['VWAP@100Y'], undefined);
  assert.equal(backfilled.values['VWAP@10Y'], undefined);
  assert.equal(typeof backfilled.values['VWAP@Y'], 'number');
  assert.equal(backfilled.values.VWAPOK, 1);

  // No daily series to compare with: nothing proves where the history starts.
  const unknown = await drainWeekly(weeklyRows(120), {});
  assert.equal(unknown.values['VWAP@100Y'], undefined);
});

test('a weekly read cut by its limit is not the whole history', async () => {
  const probe = await drainWeekly(weeklyRows(2), {});
  const readLimit = probe.db.recorded.tailLimits[0];
  assert.equal(typeof readLimit, 'number');
  // A full read ending in January 2026 starts well after 2000, and the daily series starts in the
  // tail's first week. That match alone is not enough: the read filled its limit, so older weekly
  // bars may have been left unread, and 2000's Century period is out of reach.
  const firstMonday = Date.parse('2026-01-05T05:00:00Z') - ((readLimit as number) - 1) * 7 * DAY_MS;
  assert.ok(firstMonday > Date.UTC(2000, 0, 1));
  const cut = await drainWeekly(weeklyRows(readLimit as number, firstMonday), {
    AAPL: firstMonday + 2 * DAY_MS + 9.5 * 60 * 60 * 1000,
  });
  assert.equal(cut.values['VWAP@100Y'], undefined);
  // One bar fewer than the limit, same first week: the read is everything stored.
  const whole = await drainWeekly(weeklyRows((readLimit as number) - 1, firstMonday), {
    AAPL: firstMonday + 2 * DAY_MS + 9.5 * 60 * 60 * 1000,
  });
  assert.equal(typeof whole.values['VWAP@100Y'], 'number');
});

test('a weekly series older than the daily one proves the daily is not the whole history', async () => {
  // ^GSPC on the local lake: 1w from April 2025, 1d from five bars in August 2026. The weekly tail
  // is everything stored, but nothing shows it starts at the listing either.
  const weekly = weeklyRows(67, Date.parse('2025-04-28T04:00:00Z'));
  const { values } = await drainWeekly(weekly, { AAPL: Date.parse('2026-08-24T13:30:00Z') });
  assert.equal(values['VWAP@100Y'], undefined);
  assert.equal(values['VWAP@10Y'], undefined);
  assert.equal(typeof values['VWAP@Y'], 'number', 'the 2026 period opens inside the tail');
});

test('a monthly tail compares its first month with the first daily bar', async () => {
  const monthly = Array.from({ length: 30 }, (_, index) => ({
    time: Date.UTC(2024, index, 1, 5),
    open: 100 + index,
    high: 101 + index,
    low: 99 + index,
    close: 100.5 + index,
    volume: 1_000,
  }));
  const listing = await drainWeekly(monthly, { AAPL: Date.parse('2024-01-17T14:30:00Z') }, '1M');
  assert.equal(typeof listing.values['VWAP@100Y'], 'number');
  const backfilled = await drainWeekly(monthly, { AAPL: Date.parse('2023-12-29T14:30:00Z') }, '1M');
  assert.equal(backfilled.values['VWAP@100Y'], undefined);
});

test('weekly earnings restart on the bar whose week holds the release', async () => {
  // Release on Thursday 2026-07-30 after the close; the tail's last bar is its week's Monday.
  const weekly = Array.from({ length: 30 }, (_, index) => ({
    time: Date.parse('2026-01-05T05:00:00Z') + index * 7 * DAY_MS,
    open: 100 + index,
    high: 101 + index * 2,
    low: 99 + index,
    close: 100.5 + index,
    volume: 1_000 + index,
  }));
  const last = weekly.at(-1)!;
  assert.equal(new Date(last.time).toISOString().slice(0, 10), '2026-07-27');
  const db = fakeDb(
    [{ venue: 'stocks', symbol: 'AAPL', interval: '1w' }],
    {},
    [],
    { AAPL: weekly },
    undefined,
    { AAPL: Date.parse('2026-07-30T20:33:00Z') },
  );
  await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1w'] });
  const row = db.recorded.upserted[0] as {
    values: Record<string, number>;
    previousValues: Record<string, number>;
  };
  // One bar into the new period: the average is that bar's own (H + L + C)/3.
  const ownPrice = (last.high + last.low + last.close) / 3;
  assert.ok(Math.abs(row.values['VWAP@E'] - ownPrice) < 1e-9);
  assert.equal(row.previousValues['VWAP@E'], undefined, 'the prior release is unknown');
});

test('index hourly snapshots do not claim unknown session alignment is ready', async () => {
  const db = fakeDb([{ venue: 'indices', symbol: '^GSPC', interval: '1h' }], { '^GSPC': 100 });
  await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1h'] });
  const values = db.recorded.upserted[0].values as Record<string, number>;
  assert.equal(values['Candle.Ready'], 1);
  assert.equal(values['Candle.Ready|120'], undefined);
  assert.equal(values['Candle.Ready|240'], undefined);
});

test('stock symbols without verified US exchange metadata leave derived readiness absent', async () => {
  const db = fakeDb(
    [{ venue: 'stocks', symbol: 'SAP.DE', interval: '1h' }],
    { 'SAP.DE': 100 },
    [],
    {},
    [],
  );
  await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1h'] });
  const values = db.recorded.upserted[0].values as Record<string, number>;
  assert.equal(values['Candle.Ready'], 1);
  assert.equal(values['Candle.Ready|120'], undefined);
  assert.equal(values['Candle.Ready|240'], undefined);
});

test('single-bar listings still carry native candlestick readiness', async () => {
  const db = fakeDb([{ venue: 'stocks', symbol: 'NEW', interval: '1d' }], { NEW: 1 });
  await drainSnapshotQueue(db as never, OPTIONS);
  const values = db.recorded.upserted[0].values as Record<string, number>;
  assert.equal(values['Candle.Ready'], 1);
});

test('source revision is captured before candles, exposing rewrites during computation', async () => {
  const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '1d' }], { AAPL: 300 });
  db.recorded.advanceSourceRevisionOnRead = true;
  await drainSnapshotQueue(db as never, OPTIONS);
  assert.equal(db.recorded.sourceRevision, 8);
  assert.equal(db.recorded.upserted[0].sourceRevision, 7);
});

test('a series with no usable history has its snapshot removed, not left stale', async () => {
  const db = fakeDb(
    [
      { venue: 'stocks', symbol: 'GONE', interval: '1d' },
      { venue: 'stocks', symbol: 'AAPL', interval: '1d' },
    ],
    { GONE: 0, AAPL: 300 },
  );
  const summary = await drainSnapshotQueue(db as never, OPTIONS);
  // An emptied series loses its row. A delisted one keeps its last bar and the scan leaves it out.
  assert.deepEqual(db.recorded.deleted, ['GONE']);
  assert.equal(summary.written, 1);
  // Removal is still finished work: it leaves the queue with everything else.
  assert.deepEqual(db.recorded.completed.sort(), ['AAPL', 'GONE']);
});

test('a failed batch is released for retry instead of being marked done', async () => {
  const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '1d' }], { AAPL: 300 });
  db.recorded.failNextTail = true;
  const summary = await drainSnapshotQueue(db as never, OPTIONS);
  assert.equal(summary.failed, 1);
  assert.equal(summary.written, 0);
  assert.deepEqual(db.recorded.completed, []);
  assert.deepEqual(db.recorded.released, ['AAPL']);
});

test('only maintained intervals are claimed', async () => {
  const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '1d' }], { AAPL: 300 });
  await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1d', '1h'] });
  // The interval list is a bound parameter on the claim, so an unmaintained series is never even
  // fetched -- it stays queued for a deployment that does maintain it.
  assert.equal(db.recorded.claims, 1);
});

test('All-time extremes come from the daily tail, with no second read, and only on daily rows', async () => {
  const db = fakeDb(
    [
      { venue: 'stocks', symbol: 'AAPL', interval: '1d' },
      { venue: 'stocks', symbol: 'AAPL', interval: '1h' },
      { venue: 'stocks', symbol: 'AAPL', interval: '1w' },
    ],
    { AAPL: 400 },
  );
  const summary = await drainSnapshotQueue(db as never, {
    ...OPTIONS,
    intervals: ['1d', '1h', '1w'],
  });
  assert.equal(summary.written, 3);
  assert.equal(
    db.recorded.statements.some((text) => text.includes('max(high)')),
    false,
    'the daily tail is the whole series, so no extremes statement is sent',
  );
  const daily = db.recorded.upserted.find((row) => row.interval === '1d');
  assert.equal((daily?.values as Record<string, number>)['High.All'], candleRowsAllTime(400).high);
  assert.equal((daily?.values as Record<string, number>)['Low.All'], candleRowsAllTime(400).low);
  for (const row of db.recorded.upserted.filter((row) => row.interval !== '1d')) {
    assert.equal((row.values as Record<string, number>)['High.All'], undefined);
  }
});

test('a daily history the lake has not proven to start at the listing has no All-time levels', async () => {
  const LISTING = Date.UTC(2024, 0, 1);
  const drainDaily = async (marker?: { first_trade_time: number | null; history_start_time: number | null }) => {
    const db = fakeDb(
      [
        { venue: 'stocks', symbol: 'AAPL', interval: '1d' },
        { venue: 'stocks', symbol: 'AAPL', interval: '1h' },
      ],
      { AAPL: 300 },
    );
    db.recorded.unmarked = true;
    if (marker) db.recorded.inceptionMarkers.AAPL = marker;
    await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1d', '1h'] });
    const daily = db.recorded.upserted.find((row) => row.interval === '1d');
    return { db, values: daily?.values as Record<string, number> };
  };

  // The stored series starts on 2024-01-01, and Yahoo lists the symbol there: the whole history.
  const listing = await drainDaily({ first_trade_time: LISTING, history_start_time: null });
  assert.equal(listing.values['High.All'], candleRowsAllTime(300).high);
  assert.equal(listing.values.FROMLISTING, 1);
  assert.equal(typeof listing.values['VWAP@100Y'], 'number');
  // Only the daily, weekly and monthly units read the marker.
  assert.deepEqual(listing.db.recorded.markerReads, [['AAPL']]);

  // The data-quality walk verified 2024-01-01 as the provider's first bar.
  const verified = await drainDaily({ first_trade_time: null, history_start_time: LISTING });
  assert.equal(verified.values['High.All'], candleRowsAllTime(300).high);
  assert.equal(verified.values.FROMLISTING, 1);

  for (const [label, marker, fromListing, waits] of [
    ['no marker', undefined, 0, 1],
    // Listed in 1995 and stored only from 2024: never deepened.
    [
      'long-listed',
      { first_trade_time: Date.UTC(1995, 1, 1, 14, 30), history_start_time: null },
      0,
      1,
    ],
    // Verified once, then older candles were stored below it.
    ['stale mark', { first_trade_time: null, history_start_time: LISTING + 7 * DAY_MS }, 0, 1],
    // Before 1970 no stored history ever reaches the listing: -1, not "not yet". A deeper history
    // could still reach a Decade or Century opening.
    [
      'pre-1970',
      { first_trade_time: Date.UTC(1962, 0, 2, 14, 30), history_start_time: null },
      -1,
      1,
    ],
    // The walk verified the provider has nothing before 2024, so no history ever arrives: the gap
    // is permanent and unmarked.
    [
      'pre-1970, provider verified empty below',
      { first_trade_time: Date.UTC(1962, 0, 2, 14, 30), history_start_time: LISTING },
      -1,
      undefined,
    ],
  ] as const) {
    const { values, db } = await drainDaily(marker);
    assert.equal(values['High.All'], undefined, label);
    assert.equal(values['Low.All'], undefined, label);
    assert.equal(values.FROMLISTING, fromListing, label);
    // A Century or Decade that opened before the first stored bar has no value, and the bar is
    // marked as waiting on the lake where more history could still arrive. A period opening inside
    // the tail still has one, unmarked: the first bar is 2023-12-31 in New York, so 2024 opens
    // after it.
    assert.equal(values['VWAP@100Y'], undefined, label);
    assert.equal(values['VWAP@10Y'], undefined, label);
    assert.equal(values['VWAPWAIT@100Y'], waits, label);
    assert.equal(values['VWAPWAIT@10Y'], waits, label);
    assert.equal(typeof values['VWAP@Y'], 'number', label);
    assert.equal(values['VWAPWAIT@Y'], undefined, label);
    assert.equal(typeof values['VWAP@W'], 'number', label);
    assert.equal(values.VWAPOK, 1, label);
    const hourly = db.recorded.upserted.find((row) => row.interval === '1h')?.values as Record<
      string,
      number
    >;
    assert.equal(hourly['VWAPWAIT@100Y'], undefined, `${label}: retention, not the lake, cuts 1h`);
  }
  // A proven history never waits.
  assert.equal(listing.values['VWAPWAIT@100Y'], undefined);
});

test('a daily answer that moves re-queues the weekly and monthly rows that follow it', async () => {
  const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '1d' }], { AAPL: 300 });
  const queued: unknown[][] = [];
  const query = db.query;
  db.query = async (text: string, params: unknown[] = []) => {
    if (text.includes("state.interval in ('1w', '1M')")) queued.push(params);
    return query(text, params);
  };
  // No stored answer yet (a row from before scanner-v14): the new one counts as moved.
  await drainSnapshotQueue(db as never, OPTIONS);
  assert.deepEqual(queued, [['stocks', ['AAPL']]]);
});

test('a weekly tail is the whole history only while the daily one reaches the listing', async () => {
  const dailyStart = Date.parse('2024-01-03T14:30:00Z');
  const db = fakeDb(
    [{ venue: 'stocks', symbol: 'AAPL', interval: '1w' }],
    {},
    [],
    { AAPL: weeklyRows(120) },
    undefined,
    {},
    { AAPL: dailyStart },
  );
  // The weekly tail starts in the daily series' first week, but Yahoo lists the symbol in 1995.
  db.recorded.inceptionMarkers.AAPL = {
    first_trade_time: Date.UTC(1995, 1, 1, 14, 30),
    history_start_time: null,
  };
  await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1w'] });
  const values = db.recorded.upserted[0].values as Record<string, number>;
  assert.equal(values['VWAP@100Y'], undefined);
  assert.equal(values['VWAP@10Y'], undefined);
  // Only the daily proof is missing, so the gap is the lake's to close.
  assert.equal(values['VWAPWAIT@100Y'], 1);
  assert.equal(values['VWAPWAIT@10Y'], 1);
  assert.equal(values.FROMLISTING, undefined, 'only daily rows carry it');
  assert.equal(values.VWAPOK, 1);

  // A weekly read cut by its limit is never whole, so its gap is permanent and unmarked.
  const probe = await drainWeekly(weeklyRows(2), {});
  const readLimit = probe.db.recorded.tailLimits[0] as number;
  const cut = fakeDb(
    [{ venue: 'stocks', symbol: 'AAPL', interval: '1w' }],
    {},
    [],
    { AAPL: weeklyRows(readLimit) },
    undefined,
    {},
    { AAPL: dailyStart },
  );
  cut.recorded.inceptionMarkers.AAPL = { first_trade_time: Date.UTC(1995, 1, 1, 14, 30), history_start_time: null };
  await drainSnapshotQueue(cut as never, { ...OPTIONS, intervals: ['1w'] });
  const cutValues = cut.recorded.upserted[0].values as Record<string, number>;
  assert.equal(cutValues['VWAP@100Y'], undefined);
  assert.equal(cutValues['VWAPWAIT@100Y'], undefined);
});

test('weekly or monthly trades a period before the first daily bar undo the proof of the listing', async () => {
  const LISTING = Date.UTC(2024, 0, 1);
  const drainDaily = async (
    marker: { first_trade_time: number | null; history_start_time: number | null },
    tradedPeriodBars?: { week_time: number | null; month_time: number | null },
  ) => {
    const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '1d' }], { AAPL: 300 });
    db.recorded.inceptionMarkers.AAPL = marker;
    if (tradedPeriodBars) db.recorded.tradedPeriodBars.AAPL = tradedPeriodBars;
    await drainSnapshotQueue(db as never, OPTIONS);
    return { db, values: db.recorded.upserted[0].values as Record<string, number> };
  };
  const verified = { first_trade_time: null, history_start_time: LISTING };

  // IHRPF's shape: a verified daily start, and monthly bars with volume years before it.
  const monthly = await drainDaily(verified, { week_time: null, month_time: Date.UTC(2022, 10, 1, 4) });
  assert.deepEqual(monthly.db.recorded.periodBarReads, [[`AAPL@${LISTING}`]]);
  assert.equal(monthly.values.FROMLISTING, 0);
  assert.equal(monthly.values['High.All'], undefined);
  assert.equal(monthly.values['Low.All'], undefined);
  // Yahoo's daily endpoint has nothing older, so no daily history closes the gap: a Century or
  // Decade has no value and no wait mark, as for a pre-1970 listing whose start was verified.
  assert.equal(monthly.values['VWAP@100Y'], undefined);
  assert.equal(monthly.values['VWAPWAIT@100Y'], undefined);
  assert.equal(monthly.values['VWAPWAIT@10Y'], undefined);
  assert.equal(typeof monthly.values['VWAP@Y'], 'number');

  // A first trade that agrees with the daily start, and a weekly bar with volume two weeks before
  // it. Nothing verified the daily endpoint empty below the start, so the gap waits on the lake.
  const weekly = await drainDaily(
    { first_trade_time: LISTING, history_start_time: null },
    { week_time: LISTING - 14 * DAY_MS, month_time: null },
  );
  assert.equal(weekly.values.FROMLISTING, 0);
  assert.equal(weekly.values['High.All'], undefined);
  assert.equal(weekly.values['VWAPWAIT@100Y'], 1);

  // Bars from the daily start's own week and month prove nothing, even keyed before it: Tokyo's
  // midnight on 1 January is 31 December in New York.
  const near = await drainDaily(verified, {
    week_time: Date.UTC(2023, 11, 31, 15),
    month_time: Date.UTC(2023, 11, 31, 15),
  });
  assert.equal(near.values.FROMLISTING, 1);
  assert.equal(near.values['High.All'], candleRowsAllTime(300).high);
});

test('a listing before 1970 stays -1 whatever its weekly or monthly bars, and is never probed', async () => {
  // ^SPX: Yahoo lists it in 1927, the lake holds weekly bars from 1970 and monthly ones from 1985,
  // and its daily history starts in 2013.
  const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '1d' }], { AAPL: 300 });
  db.recorded.inceptionMarkers.AAPL = {
    first_trade_time: Date.UTC(1927, 11, 30, 15),
    history_start_time: null,
  };
  db.recorded.tradedPeriodBars.AAPL = {
    week_time: Date.UTC(1970, 0, 5, 5),
    month_time: Date.UTC(1985, 0, 1, 5),
  };
  await drainSnapshotQueue(db as never, OPTIONS);
  assert.equal((db.recorded.upserted[0].values as Record<string, number>).FROMLISTING, -1);
  assert.deepEqual(db.recorded.periodBarReads, []);
});

test('a daily row whose wait marks move re-queues its weekly and monthly rows, though its answer stays', async () => {
  const LISTING = Date.UTC(2024, 0, 1);
  // The walk has verified the start, which older monthly trades disprove: 0 for good, no marks.
  const verified = { first_trade_time: null, history_start_time: LISTING };
  const drain = async (
    stored: { from_listing: number; waits: boolean },
    marker: { first_trade_time: number | null; history_start_time: number | null } = verified,
  ) => {
    const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '1d' }], { AAPL: 300 });
    db.recorded.inceptionMarkers.AAPL = marker;
    db.recorded.tradedPeriodBars.AAPL = { week_time: null, month_time: Date.UTC(2022, 10, 1, 4) };
    db.recorded.storedListingAnswers.AAPL = stored;
    const queued: unknown[][] = [];
    const query = db.query;
    db.query = async (text: string, params: unknown[] = []) => {
      if (text.includes("state.interval in ('1w', '1M')")) queued.push(params);
      return query(text, params);
    };
    await drainSnapshotQueue(db as never, OPTIONS);
    const values = db.recorded.upserted[0].values as Record<string, number>;
    assert.equal(values.FROMLISTING, 0);
    assert.equal(values['VWAPWAIT@100Y'], marker === verified ? undefined : 1);
    return queued;
  };
  // Computed while only a first trade proved it, the row waited on the lake; now it does not.
  assert.deepEqual(await drain({ from_listing: 0, waits: true }), [['stocks', ['AAPL']]]);
  // Nothing moved, so nothing is queued.
  assert.deepEqual(await drain({ from_listing: 0, waits: false }), []);
  // Proven only by a first trade that agrees, the row still waits on the lake: a recompute that
  // keeps waiting queues nothing, and one whose stored row did not wait queues the dependents.
  const firstTradeOnly = { first_trade_time: LISTING, history_start_time: null };
  assert.deepEqual(await drain({ from_listing: 0, waits: true }, firstTradeOnly), []);
  assert.deepEqual(await drain({ from_listing: 0, waits: false }, firstTradeOnly), [
    ['stocks', ['AAPL']],
  ]);
});

test('only series a marker proves are probed for older weekly or monthly trades', async () => {
  const db = fakeDb(
    [
      { venue: 'stocks', symbol: 'AAPL', interval: '1d' },
      { venue: 'stocks', symbol: 'MSFT', interval: '1d' },
      { venue: 'stocks', symbol: 'AAPL', interval: '1h' },
    ],
    { AAPL: 300, MSFT: 300 },
  );
  // Listed in 1995 and stored only from 2024: no marker proves it, so nothing can overturn one.
  db.recorded.inceptionMarkers.MSFT = { first_trade_time: Date.UTC(1995, 1, 1, 14, 30), history_start_time: null };
  await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1d', '1h'] });
  // One probe, for the daily unit's proven series; an hourly unit reads no listing proof at all.
  assert.deepEqual(db.recorded.periodBarReads, [[`AAPL@${Date.UTC(2024, 0, 1)}`]]);
});

test('a weekly row follows the same proof, so an older monthly trade leaves its Century open', async () => {
  const dailyStart = Date.parse('2024-01-03T14:30:00Z');
  const drain = async (tradedPeriodBars?: { week_time: number | null; month_time: number | null }) => {
    const db = fakeDb(
      [{ venue: 'stocks', symbol: 'AAPL', interval: '1w' }],
      {},
      [],
      { AAPL: weeklyRows(120) },
      undefined,
      {},
      { AAPL: dailyStart },
    );
    db.recorded.inceptionMarkers.AAPL = { first_trade_time: null, history_start_time: dailyStart };
    if (tradedPeriodBars) db.recorded.tradedPeriodBars.AAPL = tradedPeriodBars;
    await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1w'] });
    return { db, values: db.recorded.upserted[0].values as Record<string, number> };
  };
  // The weekly tail starts in the daily series' first week, and the walk verified the daily start.
  const proven = await drain();
  assert.deepEqual(proven.db.recorded.periodBarReads, [[`AAPL@${dailyStart}`]]);
  assert.equal(typeof proven.values['VWAP@100Y'], 'number');
  // IHRPF's shape: monthly trades from 2022-11, which the weekly tail alone cannot show.
  const older = await drain({ week_time: null, month_time: Date.UTC(2022, 10, 1, 4) });
  assert.equal(older.values['VWAP@100Y'], undefined);
  assert.equal(older.values['VWAPWAIT@100Y'], undefined, 'no daily history will arrive');
  assert.equal(typeof older.values['VWAP@Y'], 'number');
});

test('one daily refresh builds all six SNR levels from full history without native W/M series', async () => {
  const db = fakeDb([{ venue: 'stocks', symbol: 'OLD', interval: '1d' }], { OLD: 2_000 });
  await drainSnapshotQueue(db as never, OPTIONS);
  assert.deepEqual(db.recorded.tailLimits, [null]);
  const snapshot = db.recorded.upserted[0];
  assert.equal(
    snapshot.bars,
    OPTIONS.bars,
    'existing metrics retain their established tail geometry',
  );
  const values = snapshot.values as Record<string, number>;
  for (const suffix of ['', '|1W', '|1M']) {
    assert.equal(
      values[`SNRS@34${suffix}`],
      99,
      'an ancient retained event survives the snapshot tail',
    );
    assert.ok(Number.isFinite(values[`SNRR@34${suffix}`]));
  }
  assert.deepEqual(db.recorded.completed, ['OLD']);
});

test('a first-day listing receives OHLC and SNR without invented history-dependent metrics', async () => {
  const db = fakeDb([{ venue: 'stocks', symbol: 'IPO', interval: '1d' }], { IPO: 1 });
  const result = await drainSnapshotQueue(db as never, OPTIONS);
  assert.equal(result.written, 1);
  assert.deepEqual(db.recorded.deleted, []);
  const snapshot = db.recorded.upserted[0];
  const values = snapshot.values as Record<string, number>;
  assert.equal(snapshot.bars, 1);
  assert.equal(values['SNRS@34|1M'], 99);
  assert.equal(values['SNRR@34|1W'], 101);
  assert.equal(values.SMA50, undefined);
  assert.equal(values.change, undefined);
  assert.equal(values.change_abs, undefined);
});

test('every registered trend-line settings set is computed for the series being refreshed', async () => {
  const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '1d' }], { AAPL: 300 }, [
    { signature: '', options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS } },
    { signature: '@7:750:3:3:0.35:0:0', options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS, pivotBars: 7 } },
  ]);
  await drainSnapshotQueue(db as never, OPTIONS);
  const [row] = db.recorded.upserted;
  const values = row.values as Record<string, number>;
  // The marker, not a level: a ramp has no trend line to find, and the scan has to be able to tell
  // that apart from a series the snapshot has not reached yet.
  assert.equal(values.ATLOK, 1);
  assert.equal(values['ATLOK@7:750:3:3:0.35:0:0'], 1);
});

test('a series too short to hold a line is still marked searched', async () => {
  // A stock listed yesterday has one daily bar, and the worker deliberately writes a row for it
  // rather than dropping it. A line needs two points, so the geometry can only ever answer "none"
  // here -- and if that answer went unmarked, the row would read as pending forever and every scan
  // over the whole universe would report itself incomplete because of this one stock.
  const db = fakeDb([{ venue: 'stocks', symbol: 'NEWCO', interval: '1d' }], { NEWCO: 1 }, [
    { signature: '', options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS } },
  ]);
  await drainSnapshotQueue(db as never, OPTIONS);
  assert.deepEqual(db.recorded.deleted, [], 'a single-bar daily series keeps its row');
  const values = db.recorded.upserted[0].values as Record<string, number>;
  assert.equal(values.ATLOK, 1);
});

test('default trend lines and zones are ready before a user first scans them', async () => {
  const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '1d' }], { AAPL: 300 });
  await drainSnapshotQueue(db as never, OPTIONS);
  const values = db.recorded.upserted[0].values as Record<string, number>;
  assert.equal(values.ATLOK, 1);
  assert.equal(values.SRVZOK, 1);
  assert.equal(
    Object.keys(values).some((key) => key.startsWith('ATLOK@')),
    false,
  );
});

test('a one-bar intraday series is ready with no invented trend line', async () => {
  const db = fakeDb([{ venue: 'stocks', symbol: 'IPO', interval: '1m' }], { IPO: 1 });
  await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1m'] });
  assert.equal(db.recorded.upserted.length, 1);
  const values = db.recorded.upserted[0].values as Record<string, number>;
  assert.equal(values.ATLOK, 1);
  assert.equal(values.ATLR, undefined);
  assert.equal(values.change, undefined);
});

test('a 15,000-bar trendline reads its complete lookback and ATR warmup', async () => {
  const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '1h' }], { AAPL: 300 }, [
    {
      signature: '@5:15000:3:3:0.35:0:0',
      options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS, lookbackBars: 15_000 },
    },
  ]);
  await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1h'] });
  assert.deepEqual(db.recorded.tailLimits, [15_100]);
  assert.equal(
    (db.recorded.upserted[0].values as Record<string, number>)['ATLOK@5:15000:3:3:0.35:0:0'],
    1,
  );
});

test('a set whose lookback outruns the snapshot window widens the history read', async () => {
  const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '5m' }], { AAPL: 300 }, [
    { signature: '@5:1500:3:3:0.35:0:0', options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS, lookbackBars: 1_500 } },
  ]);
  await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['5m'] });
  // 1,500 lookback plus the ATR warmup. Reading only the snapshot's own 1,000 would silently
  // compute a different geometry from the one a per-scan rebuild produced.
  assert.deepEqual(db.recorded.tailLimits, [1_600]);
});

/** The latest 09:30 New York open at or before `limit`, so a test bar sits inside the age limit. */
const latestSessionOpen = (limit: number): number => {
  const day = new Date(limit);
  for (let back = 0; back < 8; back += 1) {
    for (const hour of [14, 13]) {
      const time = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() - back, hour, 30);
      if (time <= limit && isNewYorkSessionOpenKey(time)) return time;
    }
  }
  throw new Error('no session open in the last week');
};

test('a daily stock row is built on the session bar the lake lacks, its high included', async () => {
  const barTime = latestSessionOpen(Date.now() - 60 * 60_000);
  const stored: Candle[] = Array.from({ length: 300 }, (_, index) => ({
    time: barTime - (300 - index) * DAY_MS,
    open: 100 + index,
    high: 101 + index,
    low: 99 + index,
    close: 100.5 + index,
    volume: 1_000 + index,
  }));
  // The stored highs end at 400; the bar's 1,500 is in no stored row, so only the folded bar in the
  // daily tail can put it there.
  const bar = {
    time: barTime,
    open: 500,
    high: 1_500,
    low: 450,
    close: 510,
    volume: 9_999,
    session_bar: true,
    previous_time: stored.at(-1)!.time,
  };
  const db = fakeDb([{ venue: 'stocks', symbol: 'AAPL', interval: '1d' }], {}, [], {
    AAPL: [...stored, bar] as Candle[],
  });
  const summary = await drainSnapshotQueue(db as never, OPTIONS);
  assert.equal(summary.written, 1);
  const [row] = db.recorded.upserted as Array<{
    asOf: number;
    values: Record<string, number>;
    previousValues: Record<string, number>;
  }>;
  assert.equal(row.asOf, barTime);
  assert.equal(row.values.close, 510);
  assert.equal(row.previousValues.close, stored.at(-1)!.close);
  assert.equal(row.values['High.All'], 1_500);
});

/**
 * Hourly regular-session bars, 09:30 to 15:30 New York, for `sessions` weekdays from Monday
 * 2026-09-21. They stay inside daylight saving time, so 09:30 New York is 13:30Z throughout.
 */
const regularSessionHours = (sessions: number): Candle[] => {
  const candles: Candle[] = [];
  const firstOpen = Date.parse('2026-09-21T13:30:00Z');
  for (let day = 0, session = 0; session < sessions; day += 1) {
    const open = firstOpen + day * DAY_MS;
    const weekday = new Date(open).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    for (let hour = 0; hour < 7; hour += 1) {
      const index = candles.length;
      const base = 100 + Math.sin(index / 5) * 10 + index * 0.05;
      candles.push({
        time: open + hour * 60 * 60_000,
        open: base,
        high: base + 1 + (index % 3),
        low: base - 1 - (index % 2),
        close: base + Math.cos(index / 3),
        volume: 1_000 + index * 10,
      });
    }
    session += 1;
  }
  return candles;
};

/**
 * The expected two-hour bars, grouped without the code under test: New York is UTC-4 for every
 * bar above, so a bar's bucket is its minutes past 09:30 local over 120, per calendar date.
 */
const twoHourBuckets = (hourly: readonly Candle[]): Candle[] => {
  const buckets = new Map<string, Candle>();
  for (const candle of hourly) {
    const local = new Date(candle.time - 4 * 60 * 60_000);
    const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
    const bucket = Math.floor((minutes - 570) / 120);
    const key = `${local.toISOString().slice(0, 10)}#${bucket}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.high = Math.max(existing.high, candle.high);
      existing.low = Math.min(existing.low, candle.low);
      existing.close = candle.close;
      existing.volume += candle.volume;
    } else {
      buckets.set(key, { ...candle });
    }
  }
  return [...buckets.values()];
};

test('an hourly stock job writes its 2h row from session-anchored bars, stamped like its source', async () => {
  const hourly = regularSessionHours(30);
  const db = fakeDb([{ venue: 'stocks', symbol: 'NVDA', interval: '1h' }], {}, [], {
    NVDA: hourly,
  });
  const summary = await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1h'] });
  assert.equal(summary.written, 2);
  const source = db.recorded.upserted.find((row) => row.interval === '1h');
  const derived = db.recorded.upserted.find((row) => row.interval === '2h');
  assert.ok(source && derived);
  // Identical stamps are how a reader tells a `2h` row written beside its source from one left
  // behind by a rollback.
  assert.equal(derived.candleRevision, source.candleRevision);
  assert.equal(derived.sourceRevision, source.sourceRevision);
  assert.equal(derived.algoVersion, SCANNER_ALGO_VERSION);

  const buckets = twoHourBuckets(hourly);
  assert.equal(buckets.length, 120, 'four buckets a session, the last one 30 minutes long');
  assert.equal(derived.bars, buckets.length);
  assert.equal(derived.asOf, Date.parse('2026-10-30T19:30:00Z'), '15:30 New York, the last bucket');
  const expected = computeSeriesMetrics(buckets, undefined, 'America/New_York');
  assert.ok(expected);
  const values = derived.values as Record<string, number>;
  const previousValues = derived.previousValues as Record<string, number>;
  for (const [key, value] of Object.entries(expected.values)) assert.equal(values[key], value, key);
  for (const [key, value] of Object.entries(expected.previousValues)) {
    assert.equal(previousValues[key], value, `${key}[1]`);
  }
  // Not the hourly value under another name, which is what a 2h chip used to read.
  assert.notEqual(values.RSI, (source.values as Record<string, number>).RSI);
  assert.deepEqual(db.recorded.deletedKeys, []);
});

test('a listing without two-hour bars keeps its hourly row and loses its 2h row', async () => {
  const offGrid = regularSessionHours(5).map((candle) => ({ ...candle, time: candle.time - 30 * 60_000 }));
  const db = fakeDb(
    [
      { venue: 'stocks', symbol: 'SAP.DE', interval: '1h' },
      { venue: 'stocks', symbol: 'OFFGRID', interval: '1h' },
    ],
    {},
    [],
    { 'SAP.DE': regularSessionHours(5), OFFGRID: offGrid },
    // Only OFFGRID is a verified US listing, and its bars sit on the hour, off the 09:30 grid.
    ['OFFGRID'],
  );
  const summary = await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1h'] });
  assert.equal(summary.written, 2);
  assert.deepEqual(
    db.recorded.upserted.map((row) => `${row.symbol}|${row.interval}`).sort(),
    ['OFFGRID|1h', 'SAP.DE|1h'],
  );
  assert.deepEqual(db.recorded.deletedKeys.sort(), ['OFFGRID|2h', 'SAP.DE|2h']);
  for (const row of db.recorded.upserted) {
    // The marker the pending check reads agrees: no two-hour bar, no marker.
    assert.equal((row.values as Record<string, number>)['Candle.Ready|120'], undefined);
  }
});

test('an index hourly job writes no 2h row, because indices carry no session listing', async () => {
  const db = fakeDb([{ venue: 'indices', symbol: '^GSPC', interval: '1h' }], {}, [], {
    '^GSPC': regularSessionHours(5),
  });
  await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1h'] });
  assert.deepEqual(db.recorded.upserted.map((row) => row.interval), ['1h']);
  assert.deepEqual(db.recorded.deletedKeys, []);
});

test('a registered 2h trend-line set widens the hourly read and lands on the 2h row only', async () => {
  const signature = '@5:3000:3:3:0.35:0:0';
  const db = fakeDb(
    [{ venue: 'stocks', symbol: 'NVDA', interval: '1h' }],
    {},
    [{ signature, options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS, lookbackBars: 3_000 }, interval: '2h' }],
    { NVDA: regularSessionHours(30) },
  );
  await drainSnapshotQueue(db as never, { ...OPTIONS, intervals: ['1h'] });
  // 3,000 two-hour bars and the 100-bar warm-up, two source hours each, plus a cut leading bucket.
  assert.deepEqual(db.recorded.tailLimits, [2 * 3_100 + 2]);
  const byInterval = Object.fromEntries(
    db.recorded.upserted.map((row) => [row.interval, row.values as Record<string, number>]),
  );
  assert.equal(byInterval['2h'][`ATLOK${signature}`], 1);
  assert.equal(byInterval['1h'][`ATLOK${signature}`], undefined);
  assert.equal(byInterval['2h'].ATLOK, 1, 'the shipped default set rides every 2h row');
});
