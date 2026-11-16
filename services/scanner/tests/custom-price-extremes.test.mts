import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_SCANNER_FILTERS,
  applyScannerQuery,
  type ScannerQuery,
  type ScannerRow,
} from '../../../packages/scanner-core/src/index.ts';
import { selectDailyExtremeWindows, type DbQueryExecutor } from '../src/db.ts';
import { ScannerPendingError } from '../src/multi-timeframe-levels.ts';
import {
  SCANNER_CUSTOM_EXTREME_CACHE_TTL_MS,
  SCANNER_CUSTOM_EXTREME_CACHE_WINDOWS,
  enrichScannerCustomExtremes,
  scannerCustomExtremeWaiters,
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

test('a preset the snapshot left empty asks the lake only whether the history reaches it', async () => {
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
        [valid, row('PENDING')],
        activeQuery,
        OPTIONS,
      );
      // The lake's answer reaches the window, so the levels are still to come from the snapshot:
      // its high and low are never written onto the row in their place.
      assert.deepEqual(result.coverage, { candidates: 2, evaluated: 1, complete: false });
      assert.match(result.warnings[0], /unavailable for 1 of 2 candidates/);
      assert.deepEqual(result.disclosures, []);
      assert.equal(result.rows[1].technicals?.[`High.${period}`], undefined);
      assert.equal(applyScannerQuery(result.rows, activeQuery).rows[0].symbol, 'VALID');
      if (period === 'All') {
        // No opening instant, so nothing to ask: the row stays incomplete.
        assert.equal(calls.length, 0);
      } else {
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0].parameters[1], ['PENDING']);
        assert.deepEqual(calls[0].parameters[5], [true], 'levels are not read for a preset');
      }
    }
  }
});

test('All-time levels a listing older than the lake can never have are disclosed, not awaited', async () => {
  const { db, calls } = fakeExtremes();
  const highs = query({ fieldFilters: [{ field: 'newHigh', operator: 'is', value: 'All' }] });
  const candidates = [
    { ...row('VALID'), technicals: { 'High.All': 151, FROMLISTING: 1 } },
    // Listed in 1962: the lake stores nothing before 1970, so no history ever proves the listing.
    { ...row('IBM'), technicals: { FROMLISTING: -1 } },
    // Not proven yet: the marker or a deeper history may still arrive.
    { ...row('PENDING'), technicals: { FROMLISTING: 0 } },
  ];
  const result = await enrichScannerCustomExtremes(db, candidates, highs, OPTIONS);
  assert.equal(calls.length, 0, 'All has no opening instant, so the lake is never asked');
  assert.deepEqual(result.coverage, { candidates: 2, evaluated: 1, complete: false });
  assert.match(result.warnings[0], /\(All\) is unavailable for 1 of 2 candidates/);
  assert.deepEqual(result.disclosures, [
    '1 of 3 candidates listed before 1970, earlier than the lake stores, so these conditions cannot match them.',
  ]);

  // Without the pending row nothing waits, so a strict scan has nothing to refuse.
  const settled = await enrichScannerCustomExtremes(db, candidates.slice(0, 2), highs, OPTIONS);
  assert.deepEqual(settled.coverage, { candidates: 1, evaluated: 1, complete: true });
  assert.deepEqual(settled.warnings, []);
});

/** Window rows as the SQL returns them, one shape per symbol; unlisted symbols get no row. */
const fakeWindows = (shapes: Record<string, Record<string, unknown>>) => {
  const calls: Array<{ sql: string; parameters: unknown[] }> = [];
  const db = {
    query: async (sql: string, parameters: unknown[] = []) => {
      calls.push({ sql, parameters });
      const symbols = parameters[1] as string[];
      const periods = parameters[2] as string[];
      const asOfs = parameters[3] as number[];
      return {
        rows: symbols.flatMap((symbol, index) =>
          shapes[symbol]
            ? [{ symbol, period: periods[index], as_of: asOfs[index], ...shapes[symbol] }]
            : [],
        ),
      };
    },
  } as DbQueryExecutor;
  return { db, calls };
};
const LEVELS = { high: 200, low: 100, complete: true, predates: true, newest: null };
const DAY = 86_400_000;
/** No stored candle at the window's opening, and the lake proves the series lists after it. */
const LISTED_INSIDE = {
  high: null,
  low: null,
  complete: false,
  predates: false,
  newest: AS_OF,
  first_time: AS_OF - 20 * DAY,
  first_trade_time: AS_OF - 20 * DAY,
  history_start_time: null,
};

test('a listing younger than a custom window is excluded, not incomplete', async () => {
  const { db, calls } = fakeWindows({ OLD: LEVELS, NEW: LISTED_INSIDE });
  const input = [row('OLD', 133), row('NEW', 133)];
  const disclosure =
    '1 of 2 candidates listed after the 50W window opened, so these conditions cannot match them.';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await enrichScannerCustomExtremes(db, input, query(), OPTIONS);
    assert.deepEqual(result.coverage, { candidates: 1, evaluated: 1, complete: true });
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(result.disclosures, [disclosure]);
    assert.equal(result.rows[1].technicals?.['Low.50W'], undefined);
    assert.deepEqual(
      applyScannerQuery(result.rows, query()).rows.map(({ symbol }) => symbol),
      ['OLD'],
    );
  }
  assert.equal(calls.length, 1, 'the second scan is answered from the cache, still excluding NEW');

  const ranges = query({
    fieldFilters: [{ field: 'priceRangePercent', operator: 'lte', value: '100', length: '50W' }],
  });
  const range = await enrichScannerCustomExtremes(db, input, ranges, OPTIONS);
  assert.deepEqual(range.coverage, { candidates: 1, evaluated: 1, complete: true });
  assert.deepEqual(
    applyScannerQuery(range.rows, ranges).rows.map(({ symbol }) => symbol),
    ['OLD'],
  );
});

test('a series starting inside the window stays incomplete while stale or absent', async () => {
  const { db } = fakeWindows({
    BEHIND: { ...LISTED_INSIDE, newest: AS_OF - 86_400_000 },
    EMPTY: { ...LISTED_INSIDE, newest: null },
  });
  const result = await enrichScannerCustomExtremes(
    db,
    [row('BEHIND', 133), row('EMPTY', 133), row('UNANSWERED', 133)],
    query(),
    OPTIONS,
  );
  assert.deepEqual(result.coverage, { candidates: 3, evaluated: 0, complete: false });
  assert.match(result.warnings[0], /unavailable for 3 of 3 candidates/);
  assert.deepEqual(result.disclosures, []);
});

test('a current series the lake has not proven to start at its listing stays incomplete', async () => {
  const { db, calls } = fakeWindows({
    // Listed in 1995 by Yahoo's claim, but stored only from inside the window: never deepened.
    SHALLOW: { ...LISTED_INSIDE, first_trade_time: Date.UTC(1995, 1, 1, 14, 30) },
    UNMARKED: { ...LISTED_INSIDE, first_trade_time: null },
    // A verified start that older stored candles have since replaced.
    STALE_MARK: {
      ...LISTED_INSIDE,
      first_trade_time: null,
      history_start_time: AS_OF - 10 * DAY,
    },
    // Before 1970 a listing never reaches its first bar, whatever the walk verified.
    PRE_1970: {
      ...LISTED_INSIDE,
      first_trade_time: Date.UTC(1962, 0, 2, 14, 30),
      history_start_time: AS_OF - 20 * DAY,
    },
    // Yahoo's claim a day either side of the first stored candle still proves the listing.
    DAY_OFF: { ...LISTED_INSIDE, first_trade_time: AS_OF - 21 * DAY },
    VERIFIED: { ...LISTED_INSIDE, first_trade_time: null, history_start_time: AS_OF - 20 * DAY },
  });
  const symbols = ['SHALLOW', 'UNMARKED', 'STALE_MARK', 'PRE_1970', 'DAY_OFF', 'VERIFIED'];
  const result = await enrichScannerCustomExtremes(
    db,
    symbols.map((symbol) => row(symbol, 133)),
    query(),
    OPTIONS,
  );
  assert.deepEqual(result.coverage, { candidates: 4, evaluated: 0, complete: false });
  assert.match(result.warnings[0], /\(50W\) is unavailable for 4 of 4 candidates/);
  assert.deepEqual(result.disclosures, [
    '2 of 6 candidates listed after the 50W window opened, so these conditions cannot match them.',
  ]);
  assert.equal(calls.length, 1);
});

test('a preset row the snapshot left empty is excluded when its history starts inside the window', async () => {
  const { db, calls } = fakeWindows({ YOUNG: LISTED_INSIDE, PENDING: LEVELS });
  const highs = query({ fieldFilters: [{ field: 'newHigh', operator: 'is', value: '1M' }] });
  const valid = { ...row('VALID'), technicals: { 'High.1M': 151 } };

  const complete = await enrichScannerCustomExtremes(db, [valid, row('YOUNG')], highs, OPTIONS);
  assert.deepEqual(complete.coverage, { candidates: 1, evaluated: 1, complete: true });
  assert.deepEqual(complete.warnings, []);
  assert.deepEqual(complete.disclosures, [
    '1 of 2 candidates listed after the 1M window opened, so these conditions cannot match them.',
  ]);
  assert.deepEqual(calls[0].parameters[1], ['YOUNG']);
  assert.deepEqual(calls[0].parameters[5], [true]);

  const partial = await enrichScannerCustomExtremes(
    db,
    [valid, row('YOUNG'), row('PENDING')],
    highs,
    OPTIONS,
  );
  assert.deepEqual(partial.coverage, { candidates: 2, evaluated: 1, complete: false });
  assert.match(partial.warnings[0], /\(1M\) is unavailable for 1 of 2 candidates/);
  assert.equal(partial.disclosures.length, 1);
  assert.equal(partial.rows[2].technicals?.['High.1M'], undefined, 'no lake level for a preset');
  assert.deepEqual(
    applyScannerQuery(partial.rows, highs).rows.map(({ symbol }) => symbol),
    ['VALID'],
  );
});

test('a row out of reach of one window is ruled out once, whatever its other windows hold', async () => {
  const { db } = fakeWindows({ YOUNG: LISTED_INSIDE, OLD: LEVELS });
  const mixed = query({
    fieldFilters: [
      { field: 'newHigh', operator: 'is', value: '52W' },
      { field: 'percentAboveLow', operator: 'gte', value: '0', length: '30D' },
    ],
  });
  const result = await enrichScannerCustomExtremes(
    db,
    [{ ...row('OLD'), technicals: { 'High.52W': 151 } }, row('YOUNG')],
    mixed,
    OPTIONS,
  );
  assert.deepEqual(result.coverage, { candidates: 1, evaluated: 1, complete: true });
  assert.deepEqual(result.disclosures, [
    '1 of 2 candidates listed after the 52W window opened, so these conditions cannot match them.',
    '1 of 2 candidates listed after the 30D window opened, so these conditions cannot match them.',
  ]);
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
    [false],
  ]);
  assert.match(calls[0].sql, /cross join lateral/);
  assert.match(calls[0].sql, /interval = '1d'/);
  assert.match(calls[0].sql, /time >= requested.opened and time <= requested.as_of/);
  assert.match(calls[0].sql, /history.time <= requested.opened/);
  assert.match(calls[0].sql, /extremes.latest = requested.as_of/);
  // The range read runs only for a series that reaches the window and a request that wants levels;
  // the newest-candle probe only for one that does not reach it.
  assert.match(calls[0].sql, /where history.predates and not requested.history_only/);
  assert.match(calls[0].sql, /where not history.predates/);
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
    [false, false],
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

test('cache capacity evicts the oldest windows without ever truncating a result set', async () => {
  const { db, calls } = fakeExtremes();
  const rows = Array.from({ length: SCANNER_CUSTOM_EXTREME_CACHE_WINDOWS / 2 + 1 }, (_, index) =>
    row(`S${index}`, 133),
  );
  const read = (length: string) =>
    enrichScannerCustomExtremes(
      db,
      rows,
      query({ fieldFilters: [{ field: 'percentAboveLow', operator: 'gte', value: '30', length }] }),
      OPTIONS,
    );
  for (const length of ['1W', '2W']) {
    assert.equal((await read(length)).coverage.evaluated, rows.length);
  }
  // Two windows more than the cache holds were read, so the two oldest 1W windows went.
  const before = calls.length;
  assert.equal((await read('1W')).coverage.evaluated, rows.length);
  assert.deepEqual(
    calls.slice(before).flatMap((call) => call.parameters[1] as string[]),
    ['S0', 'S1'],
  );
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

test('a precomputed Price range needs both sides and never reads levels from the lake', async () => {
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
  // The one-sided rows are only asked whether their history reaches the window. It does, so they
  // stay unevaluated rather than nonmatches, and the lake's levels never complete their pair.
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].parameters[1], ['HIGHONLY', 'LOWONLY']);
  assert.deepEqual(calls[0].parameters[5], [true, true]);
  // WIDE is a known nonmatch.
  assert.deepEqual(result.coverage, { candidates: 3, evaluated: 1, complete: false });
  assert.deepEqual(
    applyScannerQuery(result.rows, rangeQuery).rows.map(({ symbol }) => symbol),
    ['TIGHT'],
  );
});

/**
 * Holds every window query until `release`, recording each batch's symbols as it starts. By
 * default the hold also ends by itself after 500 ms, so a scan that wrongly waits fails its
 * assertion, not by hanging. `null` leaves the release to the test alone.
 */
const heldExtremes = (failSafeMs: number | null = 500) => {
  const { db: underlying } = fakeExtremes();
  const started: string[][] = [];
  let release = (): void => {};
  const held = new Promise<void>((resolve) => {
    const failSafe = failSafeMs === null ? undefined : setTimeout(resolve, failSafeMs);
    release = () => {
      clearTimeout(failSafe);
      resolve();
    };
  });
  const db = {
    query: async (sql: string, parameters: unknown[]) => {
      started.push(parameters[1] as string[]);
      await held;
      return underlying.query(sql, parameters);
    },
  } as DbQueryExecutor;
  return { db, started, release: () => release() };
};
/** Lets reads run on: each handoff of the query slot takes a turn of the event loop. */
const settled = async () => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

test('a read that outlasts the pending threshold answers pending and serves the next poll', async () => {
  const { db, started, release } = heldExtremes();
  const rows = [row('AAPL', 133), row('MSFT', 133)];
  const options = { ...OPTIONS, pendingAfterMs: 5 };
  await assert.rejects(
    enrichScannerCustomExtremes(db, rows, query(), options),
    (error: unknown) =>
      error instanceof ScannerPendingError &&
      error.message ===
        'Price high/low data (50W) is being calculated for 2 candidates. Retrying shortly.',
  );
  // A poll while the read runs joins it instead of starting another.
  await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
  assert.deepEqual(started, [['AAPL', 'MSFT']]);
  release();
  await settled();
  const served = await enrichScannerCustomExtremes(db, rows, query(), options);
  assert.deepEqual(served.coverage, { candidates: 2, evaluated: 2, complete: true });
  assert.equal(served.rows[0].technicals?.['Low.50W'], 100);
  assert.equal(started.length, 1);
});

test('a poll reads only the windows whose snapshot time moved and joins the running read', async () => {
  const { db, started, release } = heldExtremes();
  const rows = [row('AAPL', 133), row('MSFT', 133), row('NVDA', 133)];
  const options = { ...OPTIONS, pendingAfterMs: 5 };
  await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
  const moved = [rows[0], rows[1], { ...rows[2], asOf: AS_OF + 86_400_000 }];
  await assert.rejects(enrichScannerCustomExtremes(db, moved, query(), options), ScannerPendingError);
  assert.deepEqual(started, [['AAPL', 'MSFT', 'NVDA'], ['NVDA']]);
  release();
  await settled();
  const served = await enrichScannerCustomExtremes(db, moved, query(), options);
  assert.deepEqual(served.coverage, { candidates: 3, evaluated: 3, complete: true });
  assert.equal(started.length, 2);
});

test('a request larger than the cache waits for its read instead of answering pending', async () => {
  // No fail-safe: building 100,002 requests can outlast one, and the read would then land before
  // the 1 ms pending timer. `release` at 20 ms always comes after that timer.
  const { db, release } = heldExtremes(null);
  const rows = Array.from({ length: SCANNER_CUSTOM_EXTREME_CACHE_WINDOWS / 2 + 1 }, (_, index) =>
    row(`S${index}`, 133),
  );
  const filters: NonNullable<ScannerQuery['fieldFilters']> = [
    { field: 'percentAboveLow', operator: 'gte', value: '30', length: '1W' },
    { field: 'percentOffHigh', operator: 'lte', value: '50', length: '2W' },
  ];
  const result = enrichScannerCustomExtremes(db, rows, query({ fieldFilters: filters }), {
    ...OPTIONS,
    pendingAfterMs: 1,
  });
  setTimeout(release, 20);
  assert.deepEqual((await result).coverage, {
    candidates: rows.length,
    evaluated: rows.length,
    complete: true,
  });
});

test('custom-window queries leave one of the pool\'s connections free', async () => {
  for (const [max, expected] of [
    [2, 1],
    [3, 2],
    [5, 4],
  ]) {
    const { db: underlying } = fakeExtremes();
    let active = 0;
    let peak = 0;
    const db = {
      options: { max },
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
    } as unknown as DbQueryExecutor;
    const rows = Array.from({ length: 2_501 }, (_, index) => row(`S${index}`, 133));
    const results = await Promise.all(
      [50, 49].map((weeks) =>
        enrichScannerCustomExtremes(
          db,
          rows,
          query({
            fieldFilters: [
              { field: 'percentAboveLow', operator: 'gte', value: '30', length: `${weeks}W` },
            ],
          }),
          { ...OPTIONS, concurrency: 4 },
        ),
      ),
    );
    assert.equal(peak, expected, `a pool of ${max}`);
    for (const result of results) assert.equal(result.coverage.complete, true);
  }
});

test('a read that fails keeps the rounds that landed, and the retry reads only the rest', async () => {
  const { db: underlying } = fakeExtremes();
  const started: string[][] = [];
  let failures = 1;
  // A pool of two runs one query at a time, so each round is one batch of 500.
  const db = {
    options: { max: 2 },
    query: async (sql: string, parameters: unknown[]) => {
      const symbols = parameters[1] as string[];
      started.push(symbols);
      if (symbols[0] === 'S500' && failures > 0) {
        failures -= 1;
        throw new Error('timeout exceeded when trying to connect');
      }
      return underlying.query(sql, parameters);
    },
  } as unknown as DbQueryExecutor;
  const rows = Array.from({ length: 1_000 }, (_, index) => row(`S${index}`, 133));
  await assert.rejects(
    enrichScannerCustomExtremes(db, rows, query(), OPTIONS),
    /timeout exceeded when trying to connect/,
  );
  const retried = await enrichScannerCustomExtremes(db, rows, query(), OPTIONS);
  assert.deepEqual(retried.coverage, { candidates: 1_000, evaluated: 1_000, complete: true });
  assert.deepEqual(
    started.map((symbols) => `${symbols[0]}+${symbols.length}`),
    ['S0+500', 'S500+500', 'S500+500'],
  );
});

test('a read that fails after its pending answer is logged', async (context) => {
  const logged: unknown[][] = [];
  context.mock.method(console, 'error', (...args: unknown[]) => {
    logged.push(args);
  });
  let fail = (_error: Error): void => {};
  const db = {
    query: () =>
      new Promise((_resolve, reject) => {
        fail = reject;
        // A scan that wrongly waits fails the assertion below instead of hanging.
        setTimeout(() => reject(new Error('fail-safe')), 500);
      }),
  } as unknown as DbQueryExecutor;
  await assert.rejects(
    enrichScannerCustomExtremes(db, [row('AAPL', 133)], query(), { ...OPTIONS, pendingAfterMs: 5 }),
    ScannerPendingError,
  );
  fail(new Error('timeout exceeded when trying to connect'));
  await settled();
  assert.equal(logged.length, 1);
  assert.match(String(logged[0][0]), /custom price-window read failed with no scan waiting on it/);
  assert.match(String(logged[0][1]), /timeout exceeded when trying to connect/);
});

test('a scan that answered pending keeps its windows together for the poll', async (context) => {
  // The 50W window is read first; a second chip's 2Y read then lands after 50W's TTL would end.
  // Without holding them together each poll would find one of the two expired.
  let now = AS_OF;
  context.mock.method(Date, 'now', () => now);
  const { db: underlying } = fakeExtremes();
  const started: string[][] = [];
  let hold: Promise<void> | null = null;
  let release = (): void => {};
  // The production pool: two connections, one window query at a time.
  const db = {
    options: { max: 2 },
    query: async (sql: string, parameters: unknown[]) => {
      started.push(parameters[1] as string[]);
      if (hold) await hold;
      return underlying.query(sql, parameters);
    },
  } as unknown as DbQueryExecutor;
  const oneWindow: NonNullable<ScannerQuery['fieldFilters']> = [
    { field: 'percentAboveLow', operator: 'gte', value: '30', length: '50W' },
  ];
  const twoWindows: NonNullable<ScannerQuery['fieldFilters']> = [
    ...oneWindow,
    { field: 'percentOffHigh', operator: 'lte', value: '50', length: '2Y' },
  ];
  const rows = [row('AAPL', 133)];
  const options = { ...OPTIONS, pendingAfterMs: 5 };
  await enrichScannerCustomExtremes(db, rows, query({ fieldFilters: oneWindow }), options);
  now += 25_000;
  hold = new Promise<void>((resolve) => {
    const failSafe = setTimeout(resolve, 500);
    release = () => {
      clearTimeout(failSafe);
      resolve();
    };
  });
  await assert.rejects(
    enrichScannerCustomExtremes(db, rows, query({ fieldFilters: twoWindows }), options),
    ScannerPendingError,
  );
  // A poll 40 s after the 50W read, while 2Y still reads: the held 50W window is not read again.
  now += 15_000;
  await assert.rejects(
    enrichScannerCustomExtremes(db, rows, query({ fieldFilters: twoWindows }), options),
    ScannerPendingError,
  );
  assert.equal(started.length, 2, 'the poll during the 2Y read re-read nothing');
  hold = null;
  release();
  await settled();
  now += 2_000;
  const polled = await enrichScannerCustomExtremes(
    db,
    rows,
    query({ fieldFilters: twoWindows }),
    options,
  );
  assert.deepEqual(polled.coverage, { candidates: 1, evaluated: 1, complete: true });
  assert.equal(started.length, 2, 'the poll re-read neither window');
});

/**
 * A fake pool of `poolMax` connections reading 1,500 candidates in batches S0, S500 and S1000: one
 * batch per round at the production capacity of one query (`poolMax` 2), two at 3. A batch named
 * in `held` waits until the test settles it, so a read can be stopped at any round.
 */
const heldRead = (
  context: { mock: { method: typeof test.mock.method } },
  poolMax: number,
  held: readonly string[],
) => {
  const clock = { now: AS_OF };
  context.mock.method(Date, 'now', () => clock.now);
  const { db: underlying } = fakeExtremes();
  const started: string[] = [];
  const holds = new Map<string, { promise: Promise<void>; settle: (failure?: Error) => void }>();
  for (const symbol of held) {
    let settle = (_failure?: Error): void => {};
    const promise = new Promise<void>((resolve, reject) => {
      // A scan that wrongly waits fails its assertions instead of hanging.
      const failSafe = setTimeout(resolve, 500);
      settle = (failure) => {
        clearTimeout(failSafe);
        if (failure) reject(failure);
        else resolve();
      };
    });
    promise.catch(() => undefined);
    holds.set(symbol, { promise, settle: (failure) => settle(failure) });
  }
  const batches: string[] = [];
  const db = {
    options: { max: poolMax },
    query: async (sql: string, parameters: unknown[]) => {
      const symbols = parameters[1] as string[];
      started.push(symbols[0]);
      batches.push(`${symbols[0]}+${symbols.length}`);
      const hold = holds.get(symbols[0]);
      if (hold) await hold.promise;
      return underlying.query(sql, parameters);
    },
  } as unknown as DbQueryExecutor;
  const rows = Array.from({ length: 1_500 }, (_, index) => row(`S${index}`, 133));
  const settle = (symbol: string, failure?: Error) => holds.get(symbol)?.settle(failure);
  return { clock, db, rows, started, batches, settle };
};

for (const poolMax of [2, 3]) {
  const pool = `a pool of ${poolMax}`;

  test(`${pool}: a poll during a long read re-reads none of its landed rounds`, async (context) => {
    const { clock, db, rows, started, settle } = heldRead(context, poolMax, ['S1000']);
    const options = { ...OPTIONS, pendingAfterMs: 5 };
    await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
    // The 5 ms pending answer is a timer, and each round's handoff is a `setImmediate`, so on a
    // busy machine the answer comes before the read reaches its held round. Wait for the read.
    await settled();
    assert.deepEqual(started, ['S0', 'S500', 'S1000']);
    clock.now += 40_000;
    await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
    settle('S1000');
    await settled();
    clock.now += 2_000;
    const polled = await enrichScannerCustomExtremes(db, rows, query(), options);
    assert.deepEqual(polled.coverage, { candidates: 1_500, evaluated: 1_500, complete: true });
    assert.deepEqual(started, ['S0', 'S500', 'S1000'], 'nothing was read twice');
  });

  test(`${pool}: a narrow scan takes windows a running read landed, without waiting or re-reading`, async (context) => {
    const { clock, db, rows, started, settle } = heldRead(context, poolMax, ['S1000']);
    const options = { ...OPTIONS, pendingAfterMs: 5 };
    await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
    clock.now += 40_000;
    const narrow = await enrichScannerCustomExtremes(db, rows.slice(0, 10), query(), options);
    assert.deepEqual(narrow.coverage, { candidates: 10, evaluated: 10, complete: true });
    settle('S1000');
    await settled();
    assert.deepEqual(started, ['S0', 'S500', 'S1000']);
  });

  test(`${pool}: a failed long read fails only the scans waiting on the round that failed`, async (context) => {
    const { clock, db, rows, started, settle } = heldRead(context, poolMax, ['S1000']);
    const options = { ...OPTIONS, pendingAfterMs: 5 };
    await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
    // As above: the scans below need S1000 to be the round in flight, not a later one.
    await settled();
    clock.now += 40_000;
    const waiting = enrichScannerCustomExtremes(db, rows.slice(1_000, 1_010), query(), {
      ...OPTIONS,
      pendingAfterMs: 400,
    });
    // A narrow scan in flight on landed rounds while the long read fails.
    const narrow = enrichScannerCustomExtremes(db, rows.slice(0, 10), query(), {
      ...OPTIONS,
      pendingAfterMs: 400,
    });
    settle('S1000', new Error('connection terminated'));
    await assert.rejects(waiting, /connection terminated/);
    assert.deepEqual((await narrow).coverage, { candidates: 10, evaluated: 10, complete: true });
    assert.deepEqual(started, ['S0', 'S500', 'S1000']);
  });

  test(`${pool}: a narrow scan reads a late-round window itself instead of waiting for the long read`, async (context) => {
    const { db, rows, started, settle } = heldRead(context, poolMax, ['S0']);
    const options = { ...OPTIONS, pendingAfterMs: 5 };
    await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
    const narrow = enrichScannerCustomExtremes(db, rows.slice(1_200, 1_201), query(), {
      ...OPTIONS,
      pendingAfterMs: 400,
    });
    settle('S0');
    assert.deepEqual((await narrow).coverage, { candidates: 1, evaluated: 1, complete: true });
    assert.ok(started.includes('S1200'), 'the narrow scan read its own window');
    await settled();
    assert.ok(
      started.indexOf('S1200') < started.indexOf('S1000'),
      'one batch behind the round in flight, before the long read reached it',
    );
  });

  test(`${pool}: a narrow scan survives the long read failing at a round it did not need`, async (context) => {
    const { db, rows, settle } = heldRead(context, poolMax, ['S0']);
    const options = { ...OPTIONS, pendingAfterMs: 5 };
    await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
    const narrow = enrichScannerCustomExtremes(db, rows.slice(1_200, 1_201), query(), {
      ...OPTIONS,
      pendingAfterMs: 400,
    });
    settle('S0', new Error('connection terminated'));
    assert.deepEqual((await narrow).coverage, { candidates: 1, evaluated: 1, complete: true });
  });

  test(`${pool}: a poll waits on rounds, not windows, and leaves no waiter after its pending answer`, async (context) => {
    const { db, rows, settle } = heldRead(context, poolMax, ['S0']);
    const options = { ...OPTIONS, pendingAfterMs: 5 };
    await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
    assert.equal(scannerCustomExtremeWaiters(db), 0, 'the first scan let go when it answered');
    const poll = enrichScannerCustomExtremes(db, rows, query(), options);
    // 1,500 windows in three rounds (two at a pool of 3): one waiter per round.
    assert.equal(scannerCustomExtremeWaiters(db), poolMax === 2 ? 3 : 2);
    await assert.rejects(poll, ScannerPendingError);
    assert.equal(scannerCustomExtremeWaiters(db), 0, 'nothing of the poll stays after its 202');
    settle('S0');
  });
}

test('a held window is read again once its reading is five minutes old', async (context) => {
  // 50W is read alone; a later scan adds 2Y, whose read stays held, so every poll answers pending
  // and renews the hold. The hold never serves a reading more than five minutes after its read.
  let now = AS_OF;
  context.mock.method(Date, 'now', () => now);
  const { db: underlying } = fakeExtremes();
  const started: string[][] = [];
  let hold: Promise<void> | null = null;
  let release = (): void => {};
  const db = {
    query: async (sql: string, parameters: unknown[]) => {
      started.push(parameters[2] as string[]);
      if (hold && (parameters[2] as string[]).includes('2Y')) await hold;
      return underlying.query(sql, parameters);
    },
  } as DbQueryExecutor;
  const oneWindow: NonNullable<ScannerQuery['fieldFilters']> = [
    { field: 'percentAboveLow', operator: 'gte', value: '30', length: '50W' },
  ];
  const twoWindows: NonNullable<ScannerQuery['fieldFilters']> = [
    ...oneWindow,
    { field: 'percentOffHigh', operator: 'lte', value: '50', length: '2Y' },
  ];
  const rows = [row('AAPL', 133)];
  const options = { ...OPTIONS, pendingAfterMs: 5 };
  await enrichScannerCustomExtremes(db, rows, query({ fieldFilters: oneWindow }), options);
  hold = new Promise<void>((resolve) => {
    const failSafe = setTimeout(resolve, 500);
    release = () => {
      clearTimeout(failSafe);
      resolve();
    };
  });
  now += 25_000;
  const poll = () =>
    assert.rejects(
      enrichScannerCustomExtremes(db, rows, query({ fieldFilters: twoWindows }), options),
      ScannerPendingError,
    );
  await poll();
  now = AS_OF + 250_000;
  await poll();
  assert.deepEqual(started, [['50W'], ['2Y']], 'held at 250 s, 50W is not read again');
  now = AS_OF + 310_000;
  await poll();
  assert.deepEqual(started, [['50W'], ['2Y'], ['50W']], 'past five minutes it is');
  release();
  await settled();
});

test('a later pending answer renews the hold on a scan\'s windows', async (context) => {
  // 50W is read at t=0. A scan adding 2Y answers pending at 10 s and again at 200 s; 2Y lands at
  // 200 s. At 320 s the first hold (to 310 s) has ended, but the renewed one (to 500 s) still
  // covers 2Y; 50W is past five minutes after its read either way.
  let now = AS_OF;
  context.mock.method(Date, 'now', () => now);
  const { db: underlying } = fakeExtremes();
  const started: string[][] = [];
  let hold: Promise<void> | null = null;
  let release = (): void => {};
  const db = {
    options: { max: 2 },
    query: async (sql: string, parameters: unknown[]) => {
      started.push(parameters[2] as string[]);
      if (hold && (parameters[2] as string[]).includes('2Y')) await hold;
      return underlying.query(sql, parameters);
    },
  } as unknown as DbQueryExecutor;
  const oneWindow: NonNullable<ScannerQuery['fieldFilters']> = [
    { field: 'percentAboveLow', operator: 'gte', value: '30', length: '50W' },
  ];
  const twoWindows: NonNullable<ScannerQuery['fieldFilters']> = [
    ...oneWindow,
    { field: 'percentOffHigh', operator: 'lte', value: '50', length: '2Y' },
  ];
  const rows = [row('AAPL', 133)];
  const options = { ...OPTIONS, pendingAfterMs: 5 };
  await enrichScannerCustomExtremes(db, rows, query({ fieldFilters: oneWindow }), options);
  hold = new Promise<void>((resolve) => {
    const failSafe = setTimeout(resolve, 500);
    release = () => {
      clearTimeout(failSafe);
      resolve();
    };
  });
  const poll = () =>
    assert.rejects(
      enrichScannerCustomExtremes(db, rows, query({ fieldFilters: twoWindows }), options),
      ScannerPendingError,
    );
  now = AS_OF + 10_000;
  await poll();
  now = AS_OF + 200_000;
  await poll();
  hold = null;
  release();
  await settled();
  now = AS_OF + 320_000;
  const served = await enrichScannerCustomExtremes(
    db,
    rows,
    query({ fieldFilters: twoWindows }),
    options,
  );
  assert.deepEqual(served.coverage, { candidates: 1, evaluated: 1, complete: true });
  assert.deepEqual(started, [['50W'], ['2Y'], ['50W']], 'only 50W, past five minutes, is read again');
});

test('a short read takes the slot ahead of a long read\'s next round', async (context) => {
  const { db, rows, started, settle } = heldRead(context, 2, ['S0']);
  const options = { ...OPTIONS, pendingAfterMs: 5 };
  await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
  // A New high 52W scan over 600 rows the snapshot left without the window's levels: the lake
  // checks them in two batches of history-only windows.
  const presetRows = Array.from({ length: 600 }, (_, index) => row(`T${index}`, 133));
  const preset = enrichScannerCustomExtremes(
    db,
    presetRows,
    query({ fieldFilters: [{ field: 'newHigh', operator: 'is', value: '52W' }] }),
    { ...OPTIONS, pendingAfterMs: 400 },
  );
  settle('S0');
  await preset;
  await settled();
  assert.deepEqual(started, ['S0', 'T0', 'T500', 'S500', 'S1000']);
});

test('a read nobody wants any more stops before its next round', async (context) => {
  const { clock, db, rows, started, settle } = heldRead(context, 2, ['S0']);
  const options = { ...OPTIONS, pendingAfterMs: 5 };
  await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
  // The scan's client stopped polling; the first round lands after its five-minute hold ended.
  clock.now += 301_000;
  settle('S0');
  await settled();
  assert.deepEqual(started, ['S0'], 'its later rounds never ran');
  // Its windows are no longer pending on it, so the next scan reads them itself.
  const next = await enrichScannerCustomExtremes(db, rows.slice(600, 601), query(), options);
  assert.deepEqual(next.coverage, { candidates: 1, evaluated: 1, complete: true });
  assert.deepEqual(started, ['S0', 'S600']);
});

test('a read whose scan still polls keeps going', async (context) => {
  const { clock, db, rows, started, settle } = heldRead(context, 2, ['S0']);
  const options = { ...OPTIONS, pendingAfterMs: 5 };
  await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
  clock.now += 25_000;
  await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
  clock.now += 15_000;
  settle('S0');
  await settled();
  assert.deepEqual(started, ['S0', 'S500', 'S1000']);
});

test('a read runs on while its scan holds the windows, so a caller asking minutes later is served', async (context) => {
  // An MCP agent asks again at its own pace, not every 2 s as the browser does.
  const { clock, db, rows, started, settle } = heldRead(context, 2, ['S0']);
  const options = { ...OPTIONS, pendingAfterMs: 5 };
  await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
  // The first round lands 40 s after the pending answer, with nobody polling meanwhile.
  clock.now += 40_000;
  settle('S0');
  await settled();
  assert.deepEqual(started, ['S0', 'S500', 'S1000'], 'the read ran on into the cache');
  // Two minutes after its pending answer the caller asks again: past the TTL, inside the hold.
  clock.now += 80_000;
  const served = await enrichScannerCustomExtremes(db, rows, query(), options);
  assert.deepEqual(served.coverage, { candidates: 1_500, evaluated: 1_500, complete: true });
  assert.deepEqual(started, ['S0', 'S500', 'S1000'], 'nothing was read again');
});

test('a narrow scan\'s hold does not carry on a long read nobody else wants', async (context) => {
  const { clock, db, rows, started, settle } = heldRead(context, 2, ['S0']);
  const options = { ...OPTIONS, pendingAfterMs: 5 };
  await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
  // Near the end of the long scan's hold, a narrow scan waits on the round in flight for ten
  // windows and takes ten windows of the next round over into its own read.
  clock.now += 290_000;
  await assert.rejects(
    enrichScannerCustomExtremes(db, [...rows.slice(0, 10), ...rows.slice(600, 610)], query(), options),
    ScannerPendingError,
  );
  // The long scan's hold has ended. The narrow scan's runs on, but its windows land with the round
  // in flight or belong to its own read.
  clock.now += 20_000;
  settle('S0');
  await settled();
  assert.deepEqual(started, ['S0', 'S600'], 'the long read stopped; the narrow read ran');
});

test('a scan whose client left neither answers pending nor holds its windows', async (context) => {
  let now = AS_OF;
  context.mock.method(Date, 'now', () => now);
  const { db, started, release } = heldExtremes();
  const rows = [row('AAPL', 133)];
  const controller = new AbortController();
  const scan = enrichScannerCustomExtremes(db, rows, query(), {
    ...OPTIONS,
    pendingAfterMs: 20,
    signal: controller.signal,
  });
  controller.abort(new Error('client left'));
  await assert.rejects(scan, /client left/);
  // Past the pending budget: no pending answer may hold the window for a poll.
  await new Promise((resolve) => setTimeout(resolve, 40));
  release();
  await settled();
  now += 40_000;
  await enrichScannerCustomExtremes(db, rows, query(), OPTIONS);
  assert.equal(started.length, 2, 'past its TTL and not held, the window was read again');
});

test('a long read\'s own poll stays wide after other reads take over some of its windows', async (context) => {
  const { db, rows, batches, settle } = heldRead(context, 2, ['S0']);
  const options = { ...OPTIONS, pendingAfterMs: 5 };
  await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
  // Two narrower scans take over 450 windows each of the long read's second and third rounds.
  for (const [from, to] of [
    [500, 950],
    [1_000, 1_450],
  ]) {
    await assert.rejects(
      enrichScannerCustomExtremes(db, rows.slice(from, to), query(), options),
      ScannerPendingError,
    );
  }
  // The long read has 600 windows left, all of them needed by its own poll, which waits for them
  // instead of reading 100 of them a second time.
  await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
  settle('S0');
  await settled();
  // The long read, shortest by then, reads the taken windows too; the two narrow reads find them
  // landed and send no query.
  assert.deepEqual(batches, ['S0+500', 'S500+500', 'S1000+500']);
});

test('a long read\'s batch leaves out windows another read landed after it started', async (context) => {
  const { db, rows, batches, settle } = heldRead(context, 2, ['S0']);
  const options = { ...OPTIONS, pendingAfterMs: 5 };
  await assert.rejects(enrichScannerCustomExtremes(db, rows, query(), options), ScannerPendingError);
  const narrow = enrichScannerCustomExtremes(db, rows.slice(600, 610), query(), {
    ...OPTIONS,
    pendingAfterMs: 400,
  });
  settle('S0');
  assert.deepEqual((await narrow).coverage, { candidates: 10, evaluated: 10, complete: true });
  await settled();
  assert.deepEqual(batches, ['S0+500', 'S600+10', 'S500+490', 'S1000+500']);
});
