import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  SCANNER_ALGO_VERSION,
  type Candle,
} from '../../../packages/scanner-core/src/index.ts';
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

interface Recorded {
  claims: number;
  upserted: Array<Record<string, unknown>>;
  completed: string[];
  deleted: string[];
  released: string[];
  failNextTail: boolean;
  extremeIntervals: string[];
  tailLimits: Array<number | null>;
  sourceRevision: number;
  advanceSourceRevisionOnRead: boolean;
}

const fakeDb = (
  queue: Array<{ venue: string; symbol: string; interval: string }>,
  bars: Record<string, number>,
  trendlineSets: Array<{ signature: string; options: Record<string, number> }> = [],
  candlesBySymbol: Record<string, Candle[]> = {},
  usSessionSymbols?: string[],
) => {
  clearTrendlineSettingsCache();
  const recorded: Recorded = {
    claims: 0,
    upserted: [],
    completed: [],
    deleted: [],
    released: [],
    failNextTail: false,
    extremeIntervals: [],
    tailLimits: [],
    sourceRevision: 7,
    advanceSourceRevisionOnRead: false,
  };
  const db = {
    recorded,
    query: async (text: string, params: unknown[] = []) => {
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
        return { rows: trendlineSets, rowCount: trendlineSets.length };
      }
      if (text.includes('from public.symbol_directory')) {
        return { rows: (usSessionSymbols ?? (params[0] as string[])).map((symbol) => ({ symbol })) };
      }
      if (text.includes('max(high) as high')) {
        recorded.extremeIntervals.push(String(params[2]));
        return { rows: (params[1] as string[]).map((symbol) => ({ symbol, high: 999, low: 3 })) };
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
            sourceRevision: (params[14] as number[])[index],
          });
        });
        return { rows: [], rowCount: symbols.length };
      }
      if (text.includes('delete from public.scanner_metrics')) {
        recorded.deleted.push(...(params[1] as string[]));
        return { rows: [], rowCount: (params[1] as string[]).length };
      }
      if (text.includes('delete from public.scanner_refresh_queue')) {
        recorded.completed.push(...(params[1] as string[]));
        return { rows: [], rowCount: 0 };
      }
      if (text.includes('set locked_until = null')) {
        recorded.released.push(...(params[1] as string[]));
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

test('an empty queue does no work at all', async () => {
  const db = fakeDb([], {});
  db.recorded.claims = 1; // force the claim to return nothing
  const summary = await drainSnapshotQueue(db as never, OPTIONS);
  assert.deepEqual(summary, { claimed: 0, written: 0, removed: 0, failed: 0 });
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
  // A delisted symbol must stop answering scans rather than keep answering with old numbers.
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

test('full-history extremes are read only for the daily rows the filters consume', async () => {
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
  assert.deepEqual(db.recorded.extremeIntervals, ['1d']);
  const daily = db.recorded.upserted.find((row) => row.interval === '1d');
  assert.equal((daily?.values as Record<string, number>)['High.All'], 999);
  assert.equal((daily?.values as Record<string, number>)['Low.All'], 3);
  for (const row of db.recorded.upserted.filter((row) => row.interval !== '1d')) {
    assert.equal((row.values as Record<string, number>)['High.All'], undefined);
  }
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
