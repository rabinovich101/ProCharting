import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  AUTOMATIC_TREND_LINE_INPUT_LIMITS,
  DEFAULT_SCANNER_FILTERS,
  collectScannerLevelRequests,
  requiredLevelBars,
  scannerLevelValues,
  type Candle,
  type ScannerFieldFilter,
  type ScannerQuery,
  type ScannerRow,
} from '../../../packages/scanner-core/src/index.ts';
import { clearScannerRefineCache, refineScannerRows, RefineLimitError } from '../src/refine.ts';

const OPTIONS = {
  venue: 'stocks' as const,
  maintainedIntervals: ['1d', '1w', '1h'],
  concurrency: 4,
  maxCandidates: 2_000,
};

const row = (symbol: string, quoteVolume: number): ScannerRow =>
  ({
    id: `stocks:${symbol}`,
    symbol,
    name: symbol,
    assetGroup: 'stocks',
    venue: 'NASDAQ',
    price: 100,
    changePercent: 0,
    volume: 1_000,
    quoteVolume,
    technicals: {},
  }) as ScannerRow;

/** Candles only need to exist for the geometry to run; their values are not asserted. */
const candleRows = (symbols: readonly string[], bars: number) =>
  symbols.flatMap((symbol) =>
    Array.from({ length: bars }, (_unused, index) => ({
      symbol,
      time: Date.UTC(2020, 0, 1) + index * 86_400_000,
      open: 100,
      high: 101,
      low: 99,
      close: 100 + (index % 7) - 3,
      volume: 1_000,
    })),
  );

let candleReads: number;
/** Symbols per candle read: one batch holds this many series in memory at once. */
let candleReadSizes: number[];

const fakeDb = (bars = 400) =>
  ({
    query: async (_text: string, params: unknown[] = []) => {
      candleReads += 1;
      const symbols = params[1] as string[];
      candleReadSizes.push(symbols.length);
      return { rows: candleRows(symbols, bars) };
    },
  }) as never;

const query = (overrides: Partial<ScannerQuery> = {}): ScannerQuery => ({
  ...DEFAULT_SCANNER_FILTERS,
  offset: 0,
  limit: 0,
  ...overrides,
});

/** A pivot S/R condition: cheap per symbol, so the budget should barely restrict it. */
const pivotQuery = () =>
  query({
    fieldFilters: [
      { field: 'srSupportDistance', operator: 'between', value: '-5', valueTo: '5', timeframe: '1D' },
    ] as never,
  });

/** A trend-line condition: ~70x the per-symbol cost, so the budget should restrict it sharply. */
const trendlineQuery = () =>
  query({
    fieldFilters: [
      {
        field: 'trendlineSupportDistance',
        operator: 'between',
        value: '-5',
        valueTo: '5',
        timeframe: '1D',
      },
    ] as never,
  });

/** The same geometry over the whole chart window: far more history per symbol. */
const deepTrendlineQuery = () =>
  query({
    fieldFilters: [
      {
        field: 'trendlineSupportDistance',
        operator: 'between',
        value: '-5',
        valueTo: '5',
        timeframe: '1D',
        trendlineOptions: {
          ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
          lookbackBars: AUTOMATIC_TREND_LINE_INPUT_LIMITS.lookbackBars.max,
        },
      },
    ] as never,
  });

beforeEach(() => {
  clearScannerRefineCache();
  candleReads = 0;
  candleReadSizes = [];
});

test('a query naming no rebuilt condition reports complete coverage and reads no history', async () => {
  const result = await refineScannerRows(
    fakeDb(),
    [row('AAPL', 100), row('MSFT', 50)],
    query(),
    OPTIONS,
  );

  assert.deepEqual(result.coverage, { candidates: 0, evaluated: 0, complete: true });
  assert.equal(candleReads, 0, 'no candle read is issued when nothing has to be rebuilt');
  assert.equal(result.warnings.length, 0);
});

test('a cheap condition is not truncated at the old flat 600', async () => {
  // The point of budgeting in time rather than in symbols: pivot S/R costs ~0.05ms/symbol, so
  // capping it at 600 hid most of the market to save a few hundredths of a second.
  const rows = Array.from({ length: 1_500 }, (_unused, index) => row(`S${index}`, 1_000_000 - index));
  const result = await refineScannerRows(fakeDb(), rows, pivotQuery(), OPTIONS);

  assert.equal(result.coverage.candidates, 1_500);
  assert.equal(result.coverage.evaluated, 1_500, 'every candidate is resolved');
  assert.equal(result.coverage.complete, true);
  assert.equal(result.warnings.length, 0, 'so no truncation warning is raised');
});

test('an expensive condition is truncated, and says so with both numbers', async () => {
  const rows = Array.from({ length: 1_500 }, (_unused, index) => row(`S${index}`, 1_000_000 - index));
  const result = await refineScannerRows(fakeDb(800), rows, trendlineQuery(), OPTIONS);

  assert.equal(result.coverage.candidates, 1_500);
  assert.ok(
    result.coverage.evaluated < 1_500,
    'trend lines cost enough per symbol to exhaust the latency budget',
  );
  assert.equal(result.coverage.complete, false);
  const warning = result.warnings.find((entry) => entry.includes('most-traded'));
  assert.ok(warning, 'the shortfall is reported');
  assert.ok(
    warning.includes(result.coverage.evaluated.toLocaleString('en-US')) && warning.includes('1,500'),
    'and carries how many were searched out of how many there were',
  );
});

test('a deeper lookback costs more per symbol, so fewer candidates are resolved', async () => {
  // The cost is the history each request reads, not the number of conditions: charging the
  // maximum lookback the same as the default window would spend a minute on the request path.
  const rows = Array.from({ length: 1_500 }, (_unused, index) => row(`S${index}`, 1_000_000 - index));
  const shallow = await refineScannerRows(fakeDb(800), rows, trendlineQuery(), OPTIONS);
  clearScannerRefineCache();
  const deep = await refineScannerRows(fakeDb(800), rows, deepTrendlineQuery(), OPTIONS);

  assert.ok(
    deep.coverage.evaluated < shallow.coverage.evaluated,
    'the deeper window exhausts the latency budget sooner',
  );
  assert.equal(deep.coverage.complete, false);
});

test('history batches shrink as the requested lookback grows', async () => {
  const rows = Array.from({ length: 600 }, (_unused, index) => row(`S${index}`, 1_000_000 - index));
  await refineScannerRows(fakeDb(10), rows, trendlineQuery(), OPTIONS);
  const defaultWindow = Math.max(...candleReadSizes);
  clearScannerRefineCache();
  candleReadSizes = [];
  await refineScannerRows(fakeDb(10), rows, deepTrendlineQuery(), OPTIONS);
  const wholeChart = Math.max(...candleReadSizes);

  assert.equal(defaultWindow, 100, 'the default window still batches 100 symbols per read');
  assert.ok(
    wholeChart < defaultWindow,
    `a 50,000-bar window batches fewer symbols, got ${wholeChart}`,
  );
});

test('truncation keeps the most-traded candidates, which is what the warning claims', async () => {
  const rows = Array.from({ length: 1_500 }, (_unused, index) => row(`S${index}`, index));
  const result = await refineScannerRows(fakeDb(800), rows, trendlineQuery(), OPTIONS);

  assert.equal(result.coverage.complete, false);
  const floor = 1_500 - result.coverage.evaluated;
  assert.ok(
    result.rows.every((entry) => entry.quoteVolume >= floor),
    'the survivors are the top of the traded-value ordering',
  );
});

test('the export ceiling is the configured one, not a hardcoded constant', async () => {
  const rows = Array.from({ length: 40 }, (_unused, index) => row(`S${index}`, 1_000 - index));
  await assert.rejects(
    () =>
      refineScannerRows(fakeDb(), rows, pivotQuery(), {
        ...OPTIONS,
        complete: true,
        maxCandidates: 25,
      }),
    (error: unknown) => error instanceof RefineLimitError && error.message.includes('25'),
    'a strict scan refuses above the configured ceiling rather than under-reporting',
  );
});

test('a settings set the snapshot carries is not rebuilt here, so nothing about it is capped', async () => {
  const rows = Array.from({ length: 900 }, (_unused, index) =>
    row(`S${index}`, 1_000_000 - index),
  );
  const result = await refineScannerRows(fakeDb(800), rows, trendlineQuery(), {
    ...OPTIONS,
    snapshotTrendlineSignatures: ['1d'],
  });
  assert.equal(candleReads, 0, 'the row already carries the values');
  assert.deepEqual(result.warnings, []);
  assert.equal(result.coverage.complete, true);
  assert.equal(result.rows.length, 900);
});

test('a set the snapshot does not carry still arrives here', async () => {
  const rows = Array.from({ length: 900 }, (_unused, index) =>
    row(`S${index}`, 1_000_000 - index),
  );
  const result = await refineScannerRows(fakeDb(800), rows, trendlineQuery(), {
    ...OPTIONS,
    snapshotTrendlineSignatures: ['1d@5:1500:3:3:0.35:0:0'],
  });
  assert.ok(candleReads > 0);
  assert.equal(result.coverage.complete, false);
});

/**
 * The lake as it actually is: a series for some symbols at an interval and none at all for the
 * rest. `fakeDb` above answers every symbol at every interval, which is the one shape that cannot
 * show what a sparse interval does to the counts.
 */
const sparseDb = (presentByInterval: Record<string, readonly string[]>, bars = 400) =>
  ({
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.includes('market_candle_revisions')) return { rows: [{ revision: 1 }] };
      candleReads += 1;
      const symbols = params[1] as string[];
      candleReadSizes.push(symbols.length);
      const present = new Set(presentByInterval[String(params[2])] ?? []);
      return { rows: candleRows(symbols.filter((symbol) => present.has(symbol)), bars) };
    },
  }) as never;

/** The shipped geometry on a timeframe the lake covers for only a fraction of the market. */
const weeklyTrendlineQuery = () =>
  query({
    fieldFilters: [
      {
        field: 'trendlineSupportDistance',
        operator: 'between',
        value: '-5',
        valueTo: '5',
        timeframe: '1W',
      },
    ] as never,
  });

test('a symbol with no series at the requested interval is a permanent gap, not a wait', async () => {
  // The reported shape: 51 daily series, 6 native weekly ones. The 45 without one were counted as
  // history that had not arrived yet, so a 1W scan asked people to wait for something that never
  // comes.
  const rows = Array.from({ length: 51 }, (_unused, index) => row(`S${index}`, 1_000_000 - index));
  const covered = rows.slice(0, 6).map((entry) => entry.symbol);

  const result = await refineScannerRows(
    sparseDb({ '1w': covered }),
    rows,
    weeklyTrendlineQuery(),
    OPTIONS,
  );

  assert.deepEqual(
    result.coverage,
    { candidates: 6, evaluated: 6, complete: true },
    'the counts are taken over the rows that could carry a weekly value',
  );
  assert.deepEqual(result.warnings, [
    'The candle lake holds no 1w series for 45 of 51 candidates, so these conditions cannot match them.',
  ]);
  assert.equal(result.rows.length, 6);
});

test('an export is not refused for good over a gap that never closes', async () => {
  const rows = Array.from({ length: 51 }, (_unused, index) => row(`S${index}`, 1_000_000 - index));
  const covered = rows.slice(0, 6).map((entry) => entry.symbol);

  const result = await refineScannerRows(
    sparseDb({ '1w': covered }),
    rows,
    weeklyTrendlineQuery(),
    { ...OPTIONS, complete: true },
  );

  assert.equal(result.rows.length, 6, 'strict mode discloses the sparsity rather than throwing');
  assert.ok(result.warnings.some((entry) => entry.includes('holds no 1w series')));
});

test('a daily scan is untouched: the base rows and the daily series are the same set', async () => {
  const rows = Array.from({ length: 51 }, (_unused, index) => row(`S${index}`, 1_000_000 - index));
  const symbols = rows.map((entry) => entry.symbol);

  const sparse = await refineScannerRows(sparseDb({ '1d': symbols }), rows, trendlineQuery(), OPTIONS);
  clearScannerRefineCache();
  const dense = await refineScannerRows(fakeDb(), rows, trendlineQuery(), OPTIONS);

  assert.deepEqual(sparse.coverage, { candidates: 51, evaluated: 51, complete: true });
  assert.deepEqual(sparse.warnings, []);
  assert.deepEqual(sparse.coverage, dense.coverage);
  assert.deepEqual(sparse.warnings, dense.warnings);
  assert.equal(sparse.rows.length, dense.rows.length);
});

test('a row missing two intervals is excluded once but disclosed under both', async () => {
  const rows = Array.from({ length: 10 }, (_unused, index) => row(`S${index}`, 1_000_000 - index));
  const result = await refineScannerRows(
    sparseDb({
      '1d': rows.slice(0, 8).map((entry) => entry.symbol),
      '1w': rows.slice(0, 6).map((entry) => entry.symbol),
    }),
    rows,
    query({
      fieldFilters: [
        {
          field: 'srSupportDistance',
          operator: 'between',
          value: '-5',
          valueTo: '5',
          timeframe: '1D',
        },
        {
          field: 'trendlineSupportDistance',
          operator: 'between',
          value: '-5',
          valueTo: '5',
          timeframe: '1W',
        },
      ] as never,
    }),
    OPTIONS,
  );

  // S8 and S9 are missing both, so the excluded set is four rows, not the six the two interval
  // counts add up to.
  assert.equal(result.coverage.candidates, 6);
  assert.equal(result.coverage.evaluated, 6);
  assert.equal(result.coverage.complete, true);
  assert.deepEqual(result.warnings.sort(), [
    'The candle lake holds no 1d series for 2 of 10 candidates, so these conditions cannot match them.',
    'The candle lake holds no 1w series for 4 of 10 candidates, so these conditions cannot match them.',
  ]);
});

test('a row that holds its series and still resolves nothing is a wait, and still refuses', async () => {
  // SNR derives from the daily source, so a candidate it cannot resolve is not sparsity -- it is a
  // base row whose daily history the lake does not have, which is an anomaly that can resolve.
  const rows = Array.from({ length: 10 }, (_unused, index) => row(`S${index}`, 1_000_000 - index));
  const snrQuery = query({
    fieldFilters: [
      {
        field: 'srMultiTimeframeSupportDistance',
        operator: 'between',
        value: '-5',
        valueTo: '5',
        length: '35',
        timeframe: '1D',
      },
    ] as never,
  });
  const db = () => sparseDb({ '1d': rows.slice(0, 7).map((entry) => entry.symbol) }, 40);

  const result = await refineScannerRows(db(), rows, snrQuery, OPTIONS);
  assert.ok(
    result.warnings.some((entry) => entry.includes('Candle history is unavailable for 3 of 10')),
    `expected the wait to survive, got ${JSON.stringify(result.warnings)}`,
  );
  assert.equal(result.coverage.complete, false);

  clearScannerRefineCache();
  await assert.rejects(
    () => refineScannerRows(db(), rows, snrQuery, { ...OPTIONS, complete: true }),
    (error: unknown) =>
      error instanceof RefineLimitError && error.message.includes('Candle history is unavailable'),
  );
});

/** 09:30-15:30 New York hourly bars for weekdays from 2026-03-16, all inside daylight time. */
const sessionHours = (sessions: number): Candle[] => {
  const candles: Candle[] = [];
  const firstOpen = Date.parse('2026-03-16T13:30:00Z');
  for (let day = 0, session = 0; session < sessions; day += 1) {
    const open = firstOpen + day * 86_400_000;
    const weekday = new Date(open).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    for (let hour = 0; hour < 7; hour += 1) {
      const index = candles.length;
      const mid = 100 + Math.sin(index / 9) * 8 + Math.sin(index / 2.3) * 2;
      candles.push({
        time: open + hour * 3_600_000,
        open: mid,
        high: mid + 1 + (index % 4) * 0.5,
        low: mid - 1 - (index % 3) * 0.5,
        close: mid + Math.cos(index / 4),
        volume: 1_000 + index,
      });
    }
    session += 1;
  }
  return candles;
};

/** Two-hour buckets grouped apart from the code under test: New York is UTC-4 throughout. */
const twoHourBuckets = (hourly: readonly Candle[]): Candle[] => {
  const buckets = new Map<string, Candle>();
  for (const candle of hourly) {
    const local = new Date(candle.time - 4 * 3_600_000);
    const bucket = Math.floor((local.getUTCHours() * 60 + local.getUTCMinutes() - 570) / 120);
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

test('a 2h pivot level regroups hourly bars at the 09:30 open, for US listings only', async () => {
  const hourly = sessionHours(140);
  const reads: Array<{ interval: unknown; limit: unknown }> = [];
  const db = {
    query: async (text: string, params: unknown[] = []) => {
      if (text.includes('from public.symbol_directory')) return { rows: [{ symbol: 'NVDA' }] };
      reads.push({ interval: params[2], limit: params[3] });
      return {
        rows: (params[1] as string[]).flatMap((symbol) =>
          hourly.map((candle) => ({ symbol, ...candle })),
        ),
      };
    },
  } as never;
  const filters: ScannerFieldFilter[] = [
    { field: 'srSupportDistance', operator: 'between', value: '-50', valueTo: '50', timeframe: '120' },
  ];
  const result = await refineScannerRows(
    db,
    [row('NVDA', 100), row('SAP', 50)],
    query({ fieldFilters: filters }),
    { ...OPTIONS, maintainedIntervals: ['1d', '1h', '2h'] },
  );
  const [request] = collectScannerLevelRequests(filters);
  const bars = requiredLevelBars([request]);
  // The lake holds no 2h candles: the hourly source is read, two hours per bar plus a cut bucket.
  assert.deepEqual(reads, [{ interval: '1h', limit: 2 * bars + 2 }]);
  // SAP is not a verified US listing, so its hourly bars have no 09:30 clock to regroup by.
  assert.deepEqual(result.rows.map((candidate) => candidate.symbol), ['NVDA']);
  assert.deepEqual(result.warnings, [
    '2-hour bars cannot be derived for 1 of 2 candidates: they are built only from a US ' +
      'listing’s regular-session hourly bars, so these conditions cannot match them.',
  ]);
  assert.equal(result.coverage.complete, true);
  const expected = twoHourBuckets(hourly).slice(-bars);
  const values = scannerLevelValues(
    expected.map((candle) => candle.high),
    expected.map((candle) => candle.low),
    request,
  );
  assert.ok(Object.keys(values).length > 0);
  for (const [key, value] of Object.entries(values)) {
    assert.equal(result.rows[0].technicals?.[key], value, key);
  }
});

test('a 2h condition needs the hourly source maintained', async () => {
  const result = await refineScannerRows(
    fakeDb(),
    [row('NVDA', 100)],
    query({
      fieldFilters: [
        { field: 'srSupportDistance', operator: 'between', value: '-5', valueTo: '5', timeframe: '120' },
      ] as never,
    }),
    { ...OPTIONS, maintainedIntervals: ['1d'] },
  );
  assert.deepEqual(result.rows, []);
  assert.deepEqual(result.warnings, [
    'The candle lake does not cover the 120 timeframe, so those conditions cannot be evaluated.',
  ]);
  assert.equal(candleReads, 0);
});
