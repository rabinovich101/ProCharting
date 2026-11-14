import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_SCANNER_FILTERS,
  applyScannerQuery,
  type ScannerQuery,
  type ScannerRow,
} from '../../../packages/scanner-core/src/index.ts';
import { selectDailyExtremeWindows, type DbQueryExecutor } from '../src/db.ts';
import {
  SCANNER_CUSTOM_EXTREME_CACHE_TTL_MS,
  enrichScannerCustomExtremes,
} from '../src/price-extremes.ts';

const OPTIONS = { venue: 'stocks' as const, maintainedIntervals: ['1d'], concurrency: 3 };
const AS_OF = Date.UTC(2026, 8, 4);
const row = (symbol: string, price = 150): ScannerRow => ({
  id: `STOCK:${symbol}`,
  symbol,
  name: symbol,
  assetGroup: 'stocks',
  venue: 'stocks',
  market: 'NASDAQ',
  currency: 'USD',
  price,
  asOf: AS_OF,
  change: 0,
  changePercent: 0,
  high: price + 1,
  low: price - 1,
  volume: 1_000,
  quoteVolume: price * 1_000,
});
const query = (overrides: Partial<ScannerQuery> = {}): ScannerQuery => ({
  ...DEFAULT_SCANNER_FILTERS,
  assetGroups: ['stocks'],
  offset: 0,
  limit: 50,
  fieldFilters: [
    { field: 'percentAboveLow', operator: 'between', value: '30', valueTo: '35', length: '50W' },
  ],
  ...overrides,
});

const fakeExtremes = (missing: string[] = []) => {
  const calls: Array<{ sql: string; parameters: unknown[] }> = [];
  const db = {
    query: async (sql: string, parameters: unknown[] = []) => {
      calls.push({ sql, parameters });
      const symbols = parameters[1] as string[];
      const periods = parameters[2] as string[];
      return {
        rows: symbols.map((symbol, index) => ({
          symbol,
          period: periods[index],
          high: 200,
          low: 100,
          complete: !missing.includes(symbol),
        })),
      };
    },
  } as DbQueryExecutor;
  return { db, calls };
};

test('an unfiltered scan never introduces per-request candle work', async () => {
  const { db, calls } = fakeExtremes();
  const input = [row('AAPL'), row('MSFT')];
  const result = await enrichScannerCustomExtremes(db, input, query({ fieldFilters: [] }), OPTIONS);
  assert.deepEqual(result.rows, input);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.coverage, { candidates: 0, evaluated: 0, complete: true });
  assert.equal(calls.length, 0);
});

test('every preset reports missing requested-side data without querying daily candles', async () => {
  for (const period of ['52W', '1M', '3M', '6M', 'All']) {
    for (const side of ['high', 'low'] as const) {
      const { db, calls } = fakeExtremes();
      const valid = {
        ...row('VALID'),
        technicals: {
          [`${side === 'high' ? 'High' : 'Low'}.${period}`]: side === 'high' ? 151 : 149,
        },
      };
      const activeQuery = query({
        fieldFilters: [
          { field: side === 'high' ? 'newHigh' : 'newLow', operator: 'is', value: period },
        ],
      });
      const result = await enrichScannerCustomExtremes(
        db,
        [valid, row('SHORT')],
        activeQuery,
        OPTIONS,
      );
      assert.deepEqual(result.coverage, { candidates: 2, evaluated: 1, complete: false });
      assert.match(result.warnings[0], /unavailable for 1 of 2 candidates/);
      assert.equal(applyScannerQuery(result.rows, activeQuery).rows[0].symbol, 'VALID');
      assert.equal(calls.length, 0);
    }
  }
});

test('known fixed nonmatches do not create missing-history warnings for other fixed conditions', async () => {
  const { db, calls } = fakeExtremes();
  const result = await enrichScannerCustomExtremes(
    db,
    [{ ...row('NO_MATCH'), technicals: { 'High.52W': 200 } }],
    query({
      fieldFilters: [
        { field: 'newHigh', operator: 'is', value: '52W' },
        { field: 'newLow', operator: 'is', value: 'All' },
      ],
    }),
    OPTIONS,
  );
  assert.deepEqual(result.coverage, { candidates: 0, evaluated: 0, complete: true });
  assert.deepEqual(result.warnings, []);
  assert.equal(calls.length, 0);
});

test('invalid stored preset levels cannot make an incomplete scan appear complete', async () => {
  const { db } = fakeExtremes();
  const result = await enrichScannerCustomExtremes(
    db,
    [0, -1, Number.NaN, Number.POSITIVE_INFINITY].map((value, index) => ({
      ...row(`INVALID${index}`),
      technicals: { 'Low.52W': value },
    })),
    query({
      fieldFilters: [{ field: 'percentAboveLow', operator: 'gte', value: '0', length: '52W' }],
    }),
    OPTIONS,
  );
  assert.deepEqual(result.coverage, { candidates: 4, evaluated: 0, complete: false });
});

test('custom fifty-week bands search every candidate including the least-traded final row', async () => {
  const { db, calls } = fakeExtremes();
  const rows = Array.from({ length: 2_501 }, (_, index) =>
    row(`S${index}`, index === 2_500 ? 133 : 150),
  );
  rows[2_500].quoteVolume = 1;
  const result = await enrichScannerCustomExtremes(db, rows, query(), OPTIONS);
  assert.deepEqual(result.coverage, { candidates: 2_501, evaluated: 2_501, complete: true });
  assert.equal(calls.flatMap((call) => call.parameters[1] as string[]).length, 2_501);
  assert.ok(calls.every((call) => (call.parameters[1] as string[]).length <= 500));
  const matches = applyScannerQuery(result.rows, query());
  assert.equal(matches.total, 1);
  assert.equal(matches.rows[0].symbol, 'S2500');
});

test('custom SQL uses daily indexed ranges bound to each snapshot and checks full-window coverage', async () => {
  const { db, calls } = fakeExtremes();
  await selectDailyExtremeWindows(db, 'indices', [
    { symbol: '^GSPC', period: '50W', asOf: AS_OF, opened: AS_OF - 350 * 86_400_000 },
  ]);
  assert.deepEqual(calls[0].parameters, [
    'indices',
    ['^GSPC'],
    ['50W'],
    [AS_OF],
    [AS_OF - 350 * 86_400_000],
  ]);
  assert.match(calls[0].sql, /cross join lateral/);
  assert.match(calls[0].sql, /interval = '1d'/);
  assert.match(calls[0].sql, /time >= requested.opened and time <= requested.as_of/);
  assert.match(calls[0].sql, /history.time <= requested.opened/);
  assert.match(calls[0].sql, /extremes.latest = requested.as_of/);
});

test('custom windows deduplicate both sides and only read candidates kept by ordinary filters', async () => {
  const { db, calls } = fakeExtremes();
  const asOf = Date.UTC(2024, 1, 29, 14, 30);
  const result = await enrichScannerCustomExtremes(
    db,
    [{ ...row('AAPL', 133), asOf }, row('MSFT')],
    query({
      query: 'AAPL',
      fieldFilters: [
        { field: 'percentOffHigh', operator: 'gte', value: '30', length: '50W' },
        {
          field: 'percentAboveLow',
          operator: 'between',
          value: '30',
          valueTo: '35',
          length: '50W',
        },
        { field: 'newHigh', operator: 'is', value: '1Y' },
      ],
    }),
    OPTIONS,
  );
  assert.deepEqual(result.coverage, { candidates: 1, evaluated: 1, complete: true });
  assert.deepEqual(calls[0].parameters, [
    'stocks',
    ['AAPL', 'AAPL'],
    ['50W', '1Y'],
    [asOf, asOf],
    [asOf - 350 * 86_400_000, Date.UTC(2023, 1, 28, 14, 30)],
  ]);
  assert.equal(result.rows[0].technicals?.['Low.50W'], 100);
  assert.equal(result.rows[0].technicals?.['High.1Y'], 200);
});

test('missing daily history is withheld and reported without changing the baseline universe', async () => {
  const { db } = fakeExtremes(['NEW']);
  const input = [row('OLD', 133), row('NEW', 133)];
  const result = await enrichScannerCustomExtremes(db, input, query(), OPTIONS);
  assert.deepEqual(result.coverage, { candidates: 2, evaluated: 1, complete: false });
  assert.match(result.warnings[0], /unavailable for 1 of 2 candidates/);
  assert.equal(result.rows[1].technicals?.['Low.50W'], undefined);
  assert.equal(applyScannerQuery(result.rows, query()).total, 1);
  assert.deepEqual(
    input.map((entry) => entry.technicals),
    [undefined, undefined],
  );
  const baseline = await enrichScannerCustomExtremes(
    db,
    input,
    query({ fieldFilters: [] }),
    OPTIONS,
  );
  assert.equal(baseline.rows.length, 2);
});

test('previous custom levels cannot survive a refreshed window whose history is missing', async () => {
  const missing: string[] = [];
  const { db } = fakeExtremes(missing);
  const first = await enrichScannerCustomExtremes(db, [row('AAPL', 133)], query(), OPTIONS);
  assert.equal(applyScannerQuery(first.rows, query()).total, 1);
  missing.push('AAPL');
  const refreshed = await enrichScannerCustomExtremes(
    db,
    first.rows.map((entry) => ({ ...entry, asOf: AS_OF + 86_400_000 })),
    query(),
    OPTIONS,
  );
  assert.deepEqual(refreshed.coverage, { candidates: 1, evaluated: 0, complete: false });
  assert.equal(refreshed.rows[0].technicals?.['High.50W'], undefined);
  assert.equal(refreshed.rows[0].technicals?.['Low.50W'], undefined);
  assert.equal(applyScannerQuery(refreshed.rows, query()).total, 0);
  assert.equal(first.rows[0].technicals?.['Low.50W'], 100);
});

test('mixed fixed and custom windows count missing history only among eligible candidates', async () => {
  const { db, calls } = fakeExtremes(['SHORT']);
  const rows = [
    { ...row('AAPL', 133), technicals: { 'High.52W': 200 } },
    { ...row('MSFT', 133), technicals: { 'High.52W': 150 } },
    { ...row('SHORT', 133), technicals: { 'High.52W': 200 } },
  ];
  const mixed = query({
    fieldFilters: [
      { field: 'percentOffHigh', operator: 'gte', value: '20', length: '52W' },
      { field: 'percentAboveLow', operator: 'between', value: '30', valueTo: '35', length: '50W' },
    ],
  });
  const result = await enrichScannerCustomExtremes(db, rows, mixed, OPTIONS);
  assert.deepEqual(calls[0].parameters[1], ['AAPL', 'SHORT']);
  assert.deepEqual(result.coverage, { candidates: 2, evaluated: 1, complete: false });
  assert.match(result.warnings[0], /unavailable for 1 of 2 candidates/);
  assert.deepEqual(
    applyScannerQuery(result.rows, mixed).rows.map((entry) => entry.symbol),
    ['AAPL'],
  );
  assert.equal(rows.length, 3);
});

test('unsupported daily history and missing row timestamps cannot appear complete', async () => {
  const { db, calls } = fakeExtremes();
  const noDaily = await enrichScannerCustomExtremes(db, [row('AAPL')], query(), {
    ...OPTIONS,
    maintainedIntervals: ['1h'],
  });
  const noStamp = await enrichScannerCustomExtremes(
    db,
    [{ ...row('AAPL'), asOf: undefined }],
    query(),
    OPTIONS,
  );
  for (const result of [noDaily, noStamp]) {
    assert.deepEqual(result.coverage, { candidates: 1, evaluated: 0, complete: false });
    assert.equal(result.warnings.length, 1);
  }
  assert.equal(calls.length, 0);
});

test('index custom filters use the full symbol verbatim and never fall under the stock ticker guard', async () => {
  const { db, calls } = fakeExtremes();
  const index = { ...row('^GSPC', 133), venue: 'indices', assetGroup: 'indices' as const };
  const result = await enrichScannerCustomExtremes(
    db,
    [index],
    query({ assetGroups: ['indices'] }),
    { ...OPTIONS, venue: 'indices' },
  );
  assert.deepEqual(result.coverage, { candidates: 1, evaluated: 1, complete: true });
  assert.equal((calls[0].parameters[1] as string[])[0], '^GSPC');
});

test('concurrent custom scans share four database slots without reducing either universe', async () => {
  const { db: underlying } = fakeExtremes();
  let active = 0;
  let peak = 0;
  const db = {
    query: async (sql: string, parameters: unknown[]) => {
      active += 1;
      peak = Math.max(peak, active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return await underlying.query(sql, parameters);
      } finally {
        active -= 1;
      }
    },
  } as DbQueryExecutor;
  const rows = Array.from({ length: 2_501 }, (_, index) => row(`S${index}`, 133));
  const results = await Promise.all(
    Array.from({ length: 3 }, (_, index) =>
      enrichScannerCustomExtremes(
        db,
        rows,
        query({
          fieldFilters: [
            { field: 'percentAboveLow', operator: 'gte', value: '30', length: `${50 - index}W` },
          ],
        }),
        { ...OPTIONS, concurrency: 4 },
      ),
    ),
  );
  assert.equal(peak, 4);
  assert.equal(active, 0);
  for (const result of results) {
    assert.deepEqual(result.coverage, { candidates: 2_501, evaluated: 2_501, complete: true });
  }
});

test('sixteen identical universes coalesce across pagination, thresholds and candidate order', async () => {
  const { db, calls } = fakeExtremes();
  const rows = Array.from({ length: 2_501 }, (_, index) => row(`S${index}`, 133));
  const results = await Promise.all(
    Array.from({ length: 16 }, (_, index) =>
      enrichScannerCustomExtremes(
        db,
        index % 2 === 0 ? rows : [...rows].reverse(),
        query({
          offset: index * 50,
          fieldFilters: [
            { field: 'percentAboveLow', operator: 'gte', value: String(index), length: '50W' },
          ],
        }),
        { ...OPTIONS, concurrency: 4 },
      ),
    ),
  );
  assert.equal(calls.length, 6);
  assert.equal(calls.flatMap((call) => call.parameters[1] as string[]).length, 2_501);
  for (const result of results) {
    assert.deepEqual(result.coverage, { candidates: 2_501, evaluated: 2_501, complete: true });
  }
  results[0].rows[0].technicals!['Low.50W'] = 1;
  const cached = await enrichScannerCustomExtremes(db, rows, query(), OPTIONS);
  assert.equal(
    cached.rows[0].technicals?.['Low.50W'],
    100,
    'result mutation cannot poison shared levels',
  );
  assert.equal(calls.length, 6);
  assert.equal(rows[0].technicals, undefined, 'the original base row remains immutable');
});

test('cache keys invalidate per-symbol timestamps and share reordered period selections', async () => {
  const { db, calls } = fakeExtremes();
  const filters: NonNullable<ScannerQuery['fieldFilters']> = [
    { field: 'percentAboveLow', operator: 'gte', value: '30', length: '50W' },
    { field: 'percentOffHigh', operator: 'lte', value: '50', length: '2Y' },
  ];
  const rows = [row('AAPL', 133)];
  await enrichScannerCustomExtremes(db, rows, query({ fieldFilters: filters }), OPTIONS);
  await enrichScannerCustomExtremes(
    db,
    rows,
    query({ fieldFilters: [...filters].reverse() }),
    OPTIONS,
  );
  assert.equal(calls.length, 1);
  await enrichScannerCustomExtremes(
    db,
    [{ ...rows[0], asOf: AS_OF + 86_400_000 }],
    query({ fieldFilters: filters }),
    OPTIONS,
  );
  assert.equal(calls.length, 2);
});

test('same-timestamp repaired history refreshes when the bounded cache expires', async (context) => {
  const { db: underlying, calls } = fakeExtremes();
  let now = AS_OF;
  let low = 100;
  context.mock.method(Date, 'now', () => now);
  const db = {
    query: async (sql: string, parameters: unknown[]) => {
      const result = await underlying.query(sql, parameters);
      return { rows: result.rows.map((entry: Record<string, unknown>) => ({ ...entry, low })) };
    },
  } as DbQueryExecutor;
  const rows = [row('AAPL', 133)];
  const first = await enrichScannerCustomExtremes(db, rows, query(), OPTIONS);
  assert.equal(first.rows[0].technicals?.['Low.50W'], 100);
  low = 80;
  now += SCANNER_CUSTOM_EXTREME_CACHE_TTL_MS - 1;
  assert.equal(
    (await enrichScannerCustomExtremes(db, rows, query(), OPTIONS)).rows[0].technicals?.['Low.50W'],
    100,
  );
  now += 1;
  assert.equal(
    (await enrichScannerCustomExtremes(db, rows, query(), OPTIONS)).rows[0].technicals?.['Low.50W'],
    80,
  );
  assert.equal(calls.length, 2);
});

test('failed coalesced loads are evicted and release their database slots for retry', async () => {
  const { db: underlying } = fakeExtremes();
  let fail = true;
  let attempts = 0;
  const db = {
    query: async (sql: string, parameters: unknown[]) => {
      attempts += 1;
      if (fail) throw new Error('temporary database failure');
      return underlying.query(sql, parameters);
    },
  } as DbQueryExecutor;
  const rows = [row('AAPL', 133)];
  const results = await Promise.allSettled(
    Array.from({ length: 4 }, () => enrichScannerCustomExtremes(db, rows, query(), OPTIONS)),
  );
  assert.ok(results.every((result) => result.status === 'rejected'));
  assert.equal(attempts, 1);
  fail = false;
  assert.equal(
    (await enrichScannerCustomExtremes(db, rows, query(), OPTIONS)).coverage.complete,
    true,
  );
  assert.equal(attempts, 2);
});

test('cache capacity evicts old selections without ever truncating their result sets', async () => {
  const { db, calls } = fakeExtremes();
  const rows = [row('AAPL', 133)];
  for (let period = 1; period <= 9; period += 1) {
    const result = await enrichScannerCustomExtremes(
      db,
      rows,
      query({
        fieldFilters: [
          { field: 'percentAboveLow', operator: 'gte', value: '30', length: `${period}W` },
        ],
      }),
      OPTIONS,
    );
    assert.equal(result.rows.length, 1);
  }
  await enrichScannerCustomExtremes(
    db,
    rows,
    query({
      fieldFilters: [{ field: 'percentAboveLow', operator: 'gte', value: '30', length: '1W' }],
    }),
    OPTIONS,
  );
  assert.equal(calls.length, 10);
});

test('a custom-window Price range reads both levels the window query returns', async () => {
  const levels: Record<string, { high: number; low: number; complete: boolean }> = {
    TIGHT: { high: 108, low: 100, complete: true },
    WIDE: { high: 140, low: 100, complete: true },
    SHORT: { high: 108, low: 100, complete: false },
  };
  const calls: unknown[][] = [];
  const db = {
    query: async (_sql: string, parameters: unknown[] = []) => {
      calls.push(parameters);
      const symbols = parameters[1] as string[];
      const periods = parameters[2] as string[];
      return {
        rows: symbols.map((symbol, index) => ({
          symbol,
          period: periods[index],
          ...levels[symbol]!,
        })),
      };
    },
  } as DbQueryExecutor;
  const rangeQuery = query({
    fieldFilters: [{ field: 'priceRangePercent', operator: 'lte', value: '10', length: '30D' }],
  });
  const result = await enrichScannerCustomExtremes(
    db,
    [row('TIGHT'), row('WIDE'), row('SHORT')],
    rangeQuery,
    OPTIONS,
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]![2], ['30D', '30D', '30D']);
  assert.deepEqual(result.coverage, { candidates: 3, evaluated: 2, complete: false });
  assert.match(result.warnings[0]!, /\(30D\) is unavailable for 1 of 3 candidates/);
  assert.deepEqual(
    applyScannerQuery(result.rows, rangeQuery).rows.map(({ symbol }) => symbol),
    ['TIGHT'],
  );
});

test('a precomputed Price range needs both sides and never queries daily candles', async () => {
  const { db, calls } = fakeExtremes();
  const rangeQuery = query({
    fieldFilters: [{ field: 'priceRangePercent', operator: 'lte', value: '10', length: '3M' }],
  });
  const result = await enrichScannerCustomExtremes(
    db,
    [
      { ...row('TIGHT'), technicals: { 'High.3M': 105, 'Low.3M': 100 } },
      { ...row('WIDE'), technicals: { 'High.3M': 150, 'Low.3M': 100 } },
      { ...row('HIGHONLY'), technicals: { 'High.3M': 105 } },
      { ...row('LOWONLY'), technicals: { 'Low.3M': 100 } },
    ],
    rangeQuery,
    OPTIONS,
  );
  assert.equal(calls.length, 0);
  // WIDE is a known nonmatch; the one-sided rows are unevaluated, not nonmatches.
  assert.deepEqual(result.coverage, { candidates: 3, evaluated: 1, complete: false });
  assert.deepEqual(
    applyScannerQuery(result.rows, rangeQuery).rows.map(({ symbol }) => symbol),
    ['TIGHT'],
  );
});
