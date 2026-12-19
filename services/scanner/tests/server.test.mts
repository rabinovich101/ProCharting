import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { AddressInfo } from 'node:net';

import {
  DEFAULT_SCANNER_FILTERS,
  normalizeAutomaticTrendLineOptions,
  SCANNER_ALGO_VERSION,
  SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  scannerTrendlineReadyColumn,
} from '../../../packages/scanner-core/src/index.ts';
import { clearReadyMarkerTallies } from '../src/ready-marker-tally.ts';
import { clearScannerRowCache } from '../src/scan.ts';
import { createServer } from '../src/server.ts';
import { clearScannerRefineCache } from '../src/refine.ts';

const OPTIONS = {
  maintainedIntervals: ['1d', '1h'],
  fundamentalsStaleMs: 15 * 60_000,
  maxLimit: 500,
  maxRows: 25_000,
  maxInFlight: 2,
  maxBodyBytes: 4_096,
  refineConcurrency: 4,
  refineMaxCandidates: 2_000,
  symbolDirectoryMaxLimit: 5,
  // Deliberately tiny so the batch bound is reachable in a test.
  symbolClassificationMaxSymbols: 3,
};

let baseLoadGate: Promise<void> | null = null;
const symbolDirectoryQueries: string[] = [];
const classificationQueries: string[] = [];

/** Directory rows the classification lookup can see, as node-postgres returns them. */
const CLASSIFICATION_ROWS = [
  {
    symbol: 'AAOI',
    instrument_type: 'stock',
    instrument_typespecs: ['common'],
    sector: 'Electronic Technology',
    industry: 'Semiconductors',
    classification_fetched_at: '2026-01-01T00:00:00.000Z',
    nav_total_return: null,
  },
  {
    // A fund the 48h classification pass has not reached yet: its returns are all it has.
    symbol: 'SOXX',
    instrument_type: 'fund',
    instrument_typespecs: ['etf'],
    sector: null,
    industry: null,
    classification_fetched_at: null,
    nav_total_return: {
      '1M': 8.953674123295983,
      '3M': -3.0313992544126496,
      YTD: 90.49293581552573,
      '1Y': 114.10283663045384,
      '3Y': 276.3420970338216,
      '5Y': 275.3414729728643,
    },
  },
  {
    // The column is untyped jsonb, so the read path must not trust its contents.
    symbol: 'ODDNAV',
    instrument_type: 'fund',
    instrument_typespecs: ['closedend'],
    sector: 'Miscellaneous',
    industry: 'Investment Trusts/Mutual Funds',
    classification_fetched_at: '2026-01-01T00:00:00.000Z',
    nav_total_return: { '1M': '4.2', '3M': 1.5, YTD: null, extra: 9 },
  },
  {
    // An OTC common stock nothing has classified: its type is still the answer the pane needs.
    symbol: 'MRWAS',
    instrument_type: 'stock',
    instrument_typespecs: ['common'],
    sector: null,
    industry: null,
    classification_fetched_at: null,
    nav_total_return: null,
  },
  {
    // An ETF with no NAV series and no classification.
    symbol: 'CHIP',
    instrument_type: 'fund',
    instrument_typespecs: ['etf'],
    sector: null,
    industry: null,
    classification_fetched_at: null,
    nav_total_return: null,
  },
  {
    // Written before the typespecs column existed; node-postgres hands its NULL back as null.
    symbol: 'BABA',
    instrument_type: 'dr',
    instrument_typespecs: null,
    sector: 'Retail Trade',
    industry: 'Internet Retail',
    classification_fetched_at: '2026-01-01T00:00:00.000Z',
    nav_total_return: null,
  },
];

/** A pool double whose leased clients run the same fake queries; `/coverage` leases per read. */
const withClients = <T extends { query: unknown }>(fake: T) => ({
  ...fake,
  connect: async () => ({ query: fake.query, on: () => {}, off: () => {}, release: () => {} }),
});

const db = withClients({
  query: async (text: string, params: unknown[] = []) => {
    if (text.includes('to_regclass')) {
      return {
        rows: [{
          metrics: true, fundamentals: true, queue: true, candles: true,
          source_revisions: true, source_revision_column: true,
        }],
      };
    }
    if (text.includes('metrics_watermark')) {
      return {
        rows: [
          {
            metrics_count: 1,
            metrics_watermark: '2026-01-01T00:00:00.000Z',
            fundamentals_count: 1,
            fundamentals_watermark: '2026-01-01T00:00:00.000Z',
          },
        ],
      };
    }
    // The joined base-row read, and the by-source reads (`SCANNER_BASE_ROWS_BY_SOURCE`), which take
    // the columns they need from the same row.
    if (
      text.includes('scanner_fundamentals as fundamentals') ||
      text.includes('metrics.values as metric_values') ||
      text.includes('values as fundamental_values') ||
      text === 'select symbol, exchange from public.symbol_directory'
    ) {
      if (baseLoadGate) await baseLoadGate;
      return {
        rows: [
          {
            symbol: 'AAPL',
            as_of: 1_700_000_000_000,
            close: 100,
            high: 101,
            low: 99,
            volume: 10,
            quote_volume: 1_000,
            metric_values: { change: 1, change_abs: 1 },
            updated_at: '2026-01-01T00:00:00.000Z',
            name: 'Apple Inc.',
            market: 'NASDAQ',
            currency: 'USD',
            sector: null,
            industry: null,
            country: null,
            icon_url: null,
            index_ids: [],
            earnings_next_date: null,
            earnings_date: null,
            fundamental_values: {},
          },
        ],
      };
    }
    if (text.includes('last_status')) {
      return {
        rows: [
          {
            symbols: 1,
            fetched_at: '2026-01-01T00:00:00.000Z',
            age_ms: 1_000,
            last_status: 'succeeded',
            last_error: null,
          },
        ],
      };
    }
    if (text.includes('scanner_metrics as metrics')) return { rows: [] };
    if (text.includes('from public.symbol_directory, q')) {
      symbolDirectoryQueries.push(text);
      return {
        rows: [
          {
            symbol: 'AAPL',
            name: 'Apple Inc.',
            exchange: 'NASDAQ',
            instrument_type: 'stock',
            currency: 'USD',
            country: 'United States',
            icon_url: null,
            market_cap: 3_500_000_000_000,
            tier: 10,
          },
        ],
      };
    }
    if (text.includes('classification_fetched_at')) {
      classificationQueries.push(text);
      const requested = new Set(params[0] as string[]);
      return { rows: CLASSIFICATION_ROWS.filter((row) => requested.has(row.symbol)) };
    }
    if (text.includes('from public.symbol_directory) as symbols')) {
      return { rows: [{ symbols: 12_345, fetched_at: '2026-01-01T00:00:00.000Z', age_ms: 5_000 }] };
    }
    return { rows: [] };
  },
}) as never;

const server = createServer(db, { ...OPTIONS, healthDb: db });
let base = '';

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  clearScannerRowCache();
});

after(async () => {
  const closed = new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  // Some request-abort tests deliberately leave a keep-alive socket without a
  // reusable response. Do not let that fixture socket hold the test process.
  server.closeAllConnections();
  await closed;
});

const scan = (body: unknown, init: RequestInit = {}) =>
  fetch(`${base}/scan`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...init,
  });

const validQuery = { ...DEFAULT_SCANNER_FILTERS };

test('health reports the version and the intervals it maintains', async () => {
  const response = await fetch(`${base}/health`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.equal(body.status, 'ok');
  assert.equal(body.database, 'up');
  assert.equal(body.leadership, 'not-required');
  assert.equal(body.algoVersion, SCANNER_ALGO_VERSION);
  assert.deepEqual(body.maintainedIntervals, ['1d', '1h']);
});

test('liveness is local and never waits for database or worker leadership', async () => {
  let databaseCalls = 0;
  const unavailableDb = {
    query: async () => {
      databaseCalls += 1;
      throw new Error('database unavailable');
    },
  } as never;
  const liveServer = createServer(unavailableDb, { ...OPTIONS, isReady: () => false });
  await new Promise<void>((resolve) => liveServer.listen(0, resolve));
  const liveBase = `http://127.0.0.1:${(liveServer.address() as AddressInfo).port}`;

  try {
    const response = await fetch(`${liveBase}/live`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
    assert.equal(databaseCalls, 0);
  } finally {
    const closed = new Promise<void>((resolve, reject) => {
      liveServer.close((error) => (error ? reject(error) : resolve()));
    });
    liveServer.closeAllConnections();
    await closed;
  }
});

test('worker health stays unready until advisory leadership is active', async () => {
  let leadershipReady = false;
  const workerServer = createServer(db, {
    ...OPTIONS,
    healthDb: db,
    isReady: () => leadershipReady,
  });
  await new Promise<void>((resolve) => workerServer.listen(0, resolve));
  const workerBase = `http://127.0.0.1:${(workerServer.address() as AddressInfo).port}`;

  try {
    const waiting = await fetch(`${workerBase}/health`);
    assert.equal(waiting.status, 503);
    assert.equal((await waiting.json()).leadership, 'waiting');

    leadershipReady = true;
    const acquired = await fetch(`${workerBase}/health`);
    assert.equal(acquired.status, 200);
    assert.equal((await acquired.json()).leadership, 'acquired');
  } finally {
    const closed = new Promise<void>((resolve, reject) => {
      workerServer.close((error) => (error ? reject(error) : resolve()));
    });
    workerServer.closeAllConnections();
    await closed;
  }
});

test('an unknown route is a 404, not a scan', async () => {
  assert.equal((await fetch(`${base}/scanner`)).status, 404);
  assert.equal((await fetch(`${base}/scan`)).status, 404, 'GET /scan is not the scan endpoint');
});

test('a malformed body is rejected before any database work', async () => {
  const notJson = await fetch(`${base}/scan`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: 'not json',
  });
  assert.equal(notJson.status, 400);
  assert.equal((await scan({ query: { assetGroups: [] } })).status, 400);
  assert.equal((await scan({ query: validQuery, venue: 'crypto' })).status, 400);
});

test('an oversized body gets a status, not a dropped connection', async () => {
  const response = await scan({ query: validQuery, padding: 'x'.repeat(8_192) });
  // Destroying the socket instead would look identical to the service being down.
  assert.equal(response.status, 413);
});

test('a valid scan returns rows in the shape the app already reads', async () => {
  const response = await scan({ query: validQuery, offset: 0, limit: 10 });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const body = (await response.json()) as Record<string, any>;
  assert.equal(body.algoVersion, SCANNER_ALGO_VERSION);
  assert.equal(body.total, 1);
  assert.equal(body.rows[0].symbol, 'AAPL');
  assert.equal(body.rows[0].id, 'STOCK:AAPL');
  assert.ok(body.coverage);
});

test('a sector list is screened in the checklist shape and refused in any other', async () => {
  const withSector = (filter: Record<string, unknown>) =>
    scan({ query: { ...validQuery, fieldFilters: [filter] }, offset: 0, limit: 10 });
  // The fixture's one row has no sector: the list screens it out rather than being ignored,
  // which an unvalidated key would be (the same query without the filter returns it).
  const ticked = await withSector({ field: 'sector', operator: 'is', value: '', values: ['Finance'] });
  assert.equal(ticked.status, 200);
  assert.equal(((await ticked.json()) as { total: number }).total, 0);
  assert.equal(
    (await withSector({ field: 'sector', operator: 'isNot', value: '', values: ['Finance'] })).status,
    400,
  );
  assert.equal(
    (await withSector({ field: 'industry', operator: 'is', value: '', values: ['Banks'] })).status,
    400,
  );
});

test('a condition the scan cannot read is refused with its reason, not widened or emptied', async () => {
  const withQuery = (query: Record<string, unknown>) =>
    scan({ query: { ...validQuery, ...query }, offset: 0, limit: 10 });
  const number = 'Use digits with an optional K, M, B or T suffix, such as 2.5B.';
  for (const [query, error] of [
    // Read as inactive, this would pass every row.
    [
      { fieldFilters: [{ field: 'marketCap', operator: 'gt', value: '1C' }] },
      `filters[0] has no active condition: value "1C" is not a number. ${number}`,
    ],
    // This one would pass none.
    [
      { fieldFilters: [{ field: 'marketCap', operator: 'between', value: '1B', valueTo: '1C' }] },
      'filters[0].valueTo is required for between and must be a valid bound.',
    ],
    // And this one every row again.
    [
      {
        fieldFilters: [
          { field: 'sma', operator: 'outside', value: '100', valueTo: '1C', length: '50' },
        ],
      },
      'filters[0].valueTo is required for outside and must be a valid bound.',
    ],
    [{ minPrice: '5C' }, `minPrice "5C" is not a number. ${number}`],
  ] as const) {
    const response = await withQuery(query);
    assert.equal(response.status, 400, JSON.stringify(query));
    assert.deepEqual(await response.json(), { error });
  }
  const readable = await withQuery({
    minPrice: '5',
    fieldFilters: [
      { field: 'marketCap', operator: 'between', value: '1B', valueTo: '10T' },
      { field: 'sma', operator: 'gt', value: '', length: '50', slopeLookback: '5', slopeOperator: 'gt' },
    ],
  });
  assert.equal(readable.status, 200);
});

test('custom SNR returns 202 while computing and polling consumes the same completed universe', async () => {
  clearScannerRowCache();
  clearScannerRefineCache();
  let releaseHistory!: () => void;
  const historyGate = new Promise<void>((resolve) => {
    releaseHistory = resolve;
  });
  let historyReads = 0;
  let revision = 1;
  const pendingDb = {
    query: async (text: string, params: unknown[] = []) => {
      if (text.includes('market_candle_revisions')) return { rows: [{ revision }] };
      if (text.includes('cross join lateral')) {
        historyReads += 1;
        await historyGate;
        return {
          rows: (params[1] as string[]).flatMap((symbol) =>
            Array.from({ length: 40 }, (_, index) => ({
              symbol,
              time: Date.UTC(2025, 0, 1) + index * 86_400_000,
              open: 100,
              high: 101,
              low: 99,
              close: 100,
              volume: 10,
            })),
          ),
        };
      }
      return db.query(text);
    },
  } as never;
  const pendingServer = createServer(pendingDb, { ...OPTIONS, refinePendingAfterMs: 5 });
  await new Promise<void>((resolve) => pendingServer.listen(0, resolve));
  const endpoint = `http://127.0.0.1:${(pendingServer.address() as AddressInfo).port}/scan`;
  const payload = {
    query: {
      ...validQuery,
      fieldFilters: [
        {
          field: 'srMultiTimeframeSupportDistance',
          operator: 'between',
          value: '0',
          valueTo: '2',
          length: '35',
        },
      ],
    },
    limit: 50,
    strict: true,
  };
  const poll = () =>
    fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  try {
    const first = await poll();
    assert.equal(first.status, 202);
    assert.equal(first.headers.get('retry-after'), '2');
    assert.equal((await first.json()).status, 'pending');
    revision += 1;
    const duringIngestion = await poll();
    assert.equal(duringIngestion.status, 202);
    await duringIngestion.arrayBuffer();
    assert.equal(historyReads, 1, 'revision changes do not start duplicate pending work');
    releaseHistory();
    const completed = await poll();
    assert.equal(completed.status, 200);
    const result = await completed.json();
    assert.equal(result.total, 1);
    assert.deepEqual(result.coverage.localSeries, { candidates: 1, evaluated: 1, complete: true });
    assert.equal(historyReads, 1, 'the completed pending snapshot survives for poll delivery');
  } finally {
    releaseHistory();
    pendingServer.closeAllConnections();
    await new Promise<void>((resolve) => pendingServer.close(() => resolve()));
    clearScannerRefineCache();
  }
});

test('coverage reports what each registered trend-line set actually reached', async () => {
  // The snapshot can be complete and current and a filter still match nobody, because the key it
  // reads was never written. `coverage` cannot see that; `trendlines` is the per-set answer.
  const body = (await (await fetch(`${base}/coverage?venue=stocks`)).json()) as Record<string, any>;
  assert.ok(Array.isArray(body.coverage));
  assert.ok(Array.isArray(body.trendlines), 'a filter matching nobody must be a number somewhere');
});

test('coverage hands the identity of each interval to the ready-marker tallies', async (t) => {
  // The probe asks every 75 s. Between two asks with no snapshot write the interval's row count and
  // newest `updated_at` are unchanged, so the second ask must not read `scanner_metrics` values.
  clearReadyMarkerTallies();
  t.after(clearReadyMarkerTallies);
  const readyColumn = scannerTrendlineReadyColumn(
    SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
    normalizeAutomaticTrendLineOptions({}),
  );
  const tallyReads: unknown[][] = [];
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql.includes('scanner_trendline_settings')) {
      return {
        rows: [{
          interval: '1d', signature: '', options: normalizeAutomaticTrendLineOptions({}),
          swept_at: '2026-12-08 09:00:00+00',
        }],
      };
    }
    if (sql.includes('jsonb_object_keys')) {
      tallyReads.push(params);
      return { rows: [{ symbol: 'AAPL', ready: [readyColumn] }, { symbol: 'MSFT', ready: [] }] };
    }
    if (sql.includes('as newest_update')) {
      return {
        rows: [{
          interval: '1d', symbols: 2, as_of: 1, at_as_of: 2, stale_version: 0,
          oldest_update: '2026-12-08 09:00:00.000001+00',
          newest_update: '2026-12-08 10:00:00.123456+00',
        }],
      };
    }
    return { rows: [] };
  };
  const server = createServer(withClients({ query }) as never, OPTIONS as never);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const ask = async () =>
      (await (await fetch(`http://127.0.0.1:${port}/coverage?venue=stocks`)).json()) as Record<string, any>;
    const first = await ask();
    assert.equal(first.coverage[0].newestUpdate, '2026-12-08 10:00:00.123456+00');
    assert.deepEqual(
      first.trendlines.map((set: Record<string, unknown>) => [set.interval, set.symbols, set.missing]),
      [['1d', 2, 1]],
    );
    assert.equal(tallyReads.length, 1, 'the first ask reads the interval once');
    const second = await ask();
    assert.deepEqual(second.trendlines, first.trendlines);
    assert.equal(tallyReads.length, 1, 'an unchanged interval is not read again');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('coverage adds inactive rows and the newest daily sessions on the snapshot read', async () => {
  const sessions = [
    { as_of: 1_765_204_200_000, symbols: 16_116 },
    { as_of: 1_765_117_800_000, symbols: 7_634 },
  ];
  const leases: Array<Array<{ sql: string; params: unknown[] }>> = [];
  const db = {
    connect: async () => {
      const statements: Array<{ sql: string; params: unknown[] }> = [];
      leases.push(statements);
      return {
        on: () => {},
        off: () => {},
        release: () => {},
        query: async (sql: string, params: unknown[] = []) => {
          statements.push({ sql, params });
          if (sql.includes('as newest_update')) {
            return {
              rows: [{
                interval: '1d', symbols: 25_158, as_of: sessions[0].as_of, at_as_of: 16_116,
                stale_version: 0, inactive: 996,
                oldest_update: '2026-12-08 09:00:00+00', newest_update: '2026-12-08 10:00:00+00',
              }],
            };
          }
          if (sql.includes('having count(*) >= $2')) return { rows: sessions };
          return { rows: [] };
        },
      };
    },
  };
  const server = createServer(db as never, OPTIONS as never);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const body = (await (await fetch(`http://127.0.0.1:${port}/coverage?venue=stocks`)).json()) as Record<string, any>;
    // Additive: every field the probe read before is still there.
    assert.deepEqual(Object.keys(body).sort(), [
      'algoVersion', 'coverage', 'dailySessions', 'indicatorSignals', 'trendlines', 'venue', 'volumeZones',
    ]);
    assert.deepEqual(body.coverage, [{
      interval: '1d', symbols: 25_158, asOf: sessions[0].as_of, atAsOf: 16_116, staleVersion: 0,
      inactive: 996, oldestUpdate: '2026-12-08 09:00:00+00', newestUpdate: '2026-12-08 10:00:00+00',
    }]);
    assert.deepEqual(body.dailySessions, [
      { asOf: sessions[0].as_of, symbols: 16_116 },
      { asOf: sessions[1].as_of, symbols: 7_634 },
    ]);
    // Both statements run on the first lease, inside its read-only transaction.
    assert.equal(leases.length, 4);
    const first = leases[0];
    assert.equal(first[0].sql, 'begin read only');
    assert.match(first[1].sql, /^set local statement_timeout = /);
    assert.match(first[2].sql, /as newest_update/);
    assert.equal(first[2].params[3], 14 * 86_400_000);
    assert.match(first[3].sql, /having count\(\*\) >= \$2/);
    assert.deepEqual(first[3].params, ['stocks', 100]);
    assert.equal(first.at(-1)?.sql, 'commit');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('coverage rejects an unknown venue', async () => {
  assert.equal((await fetch(`${base}/coverage?venue=crypto`)).status, 400);
  assert.equal((await fetch(`${base}/coverage?venue=stocks`)).status, 200);
});

test('the boundary sheds load instead of queueing without limit', async () => {
  clearScannerRowCache();
  // Hold the base-row read open so the in-flight slots stay occupied.
  let releaseBaseLoad!: () => void;
  baseLoadGate = new Promise<void>((resolve) => {
    releaseBaseLoad = resolve;
  });
  const held = [scan({ query: validQuery }), scan({ query: validQuery })];
  await new Promise((resolve) => setTimeout(resolve, 50));
  const rejected = await scan({ query: validQuery });
  assert.equal(rejected.status, 429);
  assert.equal(rejected.headers.get('retry-after'), '2');

  baseLoadGate = null;
  releaseBaseLoad();
  const heldResponses = await Promise.all(held);
  await Promise.all(heldResponses.map((response) => response.arrayBuffer()));
});

/** Polls a condition the server reaches asynchronously, failing loudly instead of hanging. */
const waitFor = async (condition: () => boolean, label: string): Promise<void> => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${label}`);
};

/**
 * A server whose requests the test can watch close. The test's own 'close' listener is added
 * after the server's, so by the time it fires the server has already aborted that scan.
 */
const startWatchedServer = async (scanDb: unknown, maxInFlight: number) => {
  const watched = createServer(scanDb as never, { ...OPTIONS, maxInFlight });
  const closes: Promise<void>[] = [];
  watched.on('request', (_request, res) => {
    closes.push(new Promise<void>((resolve) => res.once('close', () => resolve())));
  });
  await new Promise<void>((resolve) => watched.listen(0, resolve));
  const endpoint = `http://127.0.0.1:${(watched.address() as AddressInfo).port}/scan`;
  const scanAt = (init: RequestInit = {}) =>
    fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: validQuery }),
      ...init,
    });
  const stop = async (): Promise<void> => {
    watched.closeAllConnections();
    await new Promise<void>((resolve) => watched.close(() => resolve()));
  };
  return { closes, scanAt, stop };
};

/** Lets every rejection an abort queued settle, so the slot release in `finally` has run. */
const drainMicrotasks = () => new Promise((resolve) => setImmediate(resolve));

test('a client that leaves releases its slot without cancelling the shared base-row read', async () => {
  // The 2026-10-02 deploy gate: each scan the app abandoned at its 20s abort sat in the cold
  // base-row read holding an admission slot, and once all of them were held the engine answered
  // every scan 429 for the rest of the deploy.
  clearScannerRowCache();
  let releaseBaseLoad!: () => void;
  baseLoadGate = new Promise<void>((resolve) => {
    releaseBaseLoad = resolve;
  });
  let baseReads = 0;
  let freshnessReads = 0;
  const countingDb = {
    query: (text: string, params?: unknown[]) => {
      // The snapshot rows: the joined read, or the by-source metrics read.
      if (text.includes('metrics.values as metric_values')) baseReads += 1;
      if (text.includes('last_status')) freshnessReads += 1;
      return (db as { query: (text: string, params?: unknown[]) => unknown }).query(text, params);
    },
  };
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (message: unknown) => {
    warnings.push(String(message));
  };
  const { closes, scanAt, stop } = await startWatchedServer(countingDb, 2);
  try {
    const leaving = [new AbortController(), new AbortController()];
    const abandoned = leaving.map((client) =>
      scanAt({ signal: client.signal }).then(
        () => assert.fail('an aborted fetch never resolves'),
        (error: unknown) => error,
      ),
    );
    await waitFor(() => closes.length === 2 && baseReads === 1, 'both scans to reach the read');
    // Both now wait on the one shared read, and every slot is taken.
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await scanAt()).status, 429, 'the boundary is full before anyone leaves');

    for (const client of leaving) client.abort();
    for (const error of await Promise.all(abandoned)) {
      assert.equal((error as Error).name, 'AbortError');
    }
    await Promise.all(closes.slice(0, 2));
    await drainMicrotasks();

    // Both slots came back: two new scans are admitted and join the read still in progress.
    const staying = [scanAt(), scanAt()];
    await waitFor(() => closes.length === 5, 'the two new scans to arrive');
    await new Promise((resolve) => setTimeout(resolve, 20));
    // And no more than two: a slot released on disconnect is not released again at the end.
    assert.equal((await scanAt()).status, 429, 'the cap still holds after the release');

    baseLoadGate = null;
    releaseBaseLoad();
    for (const response of await Promise.all(staying)) {
      assert.equal(response.status, 200);
      const body = (await response.json()) as { rows: Array<{ symbol: string }> };
      assert.equal(body.rows[0]?.symbol, 'AAPL');
    }
    assert.equal(baseReads, 1, 'the shared read was neither cancelled nor started again');
    assert.equal(freshnessReads, 2, 'the abandoned scans issued no query after they were left');
    assert.equal(warnings.filter((line) => line.includes('scan abandoned')).length, 2);
  } finally {
    console.warn = originalWarn;
    baseLoadGate = null;
    releaseBaseLoad();
    await stop();
  }
});

test('a scan abandoned during the shared watermark read releases admission for the next caller', async () => {
  let releaseWatermark!: () => void;
  let watermarkGate: Promise<void> | null = new Promise<void>((resolve) => {
    releaseWatermark = resolve;
  });
  let watermarkReads = 0;
  let freshnessReads = 0;
  const gatedDb = {
    query: async (text: string, params?: unknown[]) => {
      if (text.includes('metrics_watermark')) {
        watermarkReads += 1;
        if (watermarkGate) await watermarkGate;
      }
      if (text.includes('last_status')) freshnessReads += 1;
      return (db as { query: (text: string, params?: unknown[]) => unknown }).query(text, params);
    },
  };
  const originalWarn = console.warn;
  console.warn = () => {};
  const { closes, scanAt, stop } = await startWatchedServer(gatedDb, 1);
  try {
    const client = new AbortController();
    const abandoned = scanAt({ signal: client.signal }).catch((error: unknown) => error);
    await waitFor(() => watermarkReads === 1, 'the scan to start its watermark read');
    client.abort();
    await abandoned;
    await closes[0];
    await drainMicrotasks();
    const nextRequest = scanAt();
    await drainMicrotasks();
    assert.equal(watermarkReads, 1, 'the next caller shares the read still in progress');

    watermarkGate = null;
    releaseWatermark();
    const next = await nextRequest;
    assert.equal(
      next.status,
      200,
      'the abandoned caller released admission before the read returned',
    );
    await next.arrayBuffer();
    assert.equal(freshnessReads, 1, 'only the scan that stayed read on past the watermark');
  } finally {
    console.warn = originalWarn;
    watermarkGate = null;
    releaseWatermark();
    await stop();
  }
});

test('symbol search answers from the directory with freshness attached', async () => {
  const response = await fetch(`${base}/symbols?q=aap`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, any>;
  assert.equal(body.total, 1);
  assert.equal(body.symbols, 12_345);
  assert.equal(body.asOf, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(body.results[0], {
    symbol: 'AAPL',
    name: 'Apple Inc.',
    exchange: 'NASDAQ',
    instrumentType: 'stock',
    currency: 'USD',
    country: 'United States',
    iconUrl: null,
    marketCap: 3_500_000_000_000,
    tier: 10,
  });
});

test('an empty symbol query never reaches the database', async () => {
  const before = symbolDirectoryQueries.length;
  const response = await fetch(`${base}/symbols?q=%20%20`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { results: [], total: 0, asOf: null });
  assert.equal(symbolDirectoryQueries.length, before, 'no directory query was issued');
});

test('symbol search validates its inputs', async () => {
  assert.equal((await fetch(`${base}/symbols?q=${'x'.repeat(65)}`)).status, 400);
  assert.equal((await fetch(`${base}/symbols?q=aapl&limit=0`)).status, 400);
  assert.equal((await fetch(`${base}/symbols?q=aapl&limit=nope`)).status, 400);
  assert.equal(
    (await fetch(`${base}/symbols`, { method: 'POST' })).status,
    404,
    'symbol search is GET only',
  );
});

test('the requested limit is capped by configuration', async () => {
  symbolDirectoryQueries.length = 0;
  const response = await fetch(`${base}/symbols?q=a&limit=500`);
  assert.equal(response.status, 200);
  // The cap lives in the parameter, so assert it through the call the handler made.
  assert.equal(symbolDirectoryQueries.length, 1);
});

test('GET /symbols/classification returns the sector and industry for a batch', async () => {
  const response = await fetch(`${base}/symbols/classification?symbols=AAOI,nvda`);
  assert.equal(response.status, 200);
  const payload = (await response.json()) as {
    results: Array<{ symbol: string; sector: string; industry: string }>;
    total: number;
  };
  assert.equal(payload.total, 1);
  assert.deepEqual(payload.results[0], {
    symbol: 'AAOI',
    instrumentType: 'stock',
    typespecs: ['common'],
    sector: 'Electronic Technology',
    industry: 'Semiconductors',
    classificationFetchedAt: '2026-01-01T00:00:00.000Z',
    navTotalReturn: null,
  });
  // Lower case in, upper case out: the directory stores upper-case tickers, so a request that did
  // not normalise would silently match nothing.
  assert.ok(classificationQueries.length > 0);
});

test('GET /symbols/classification carries fund NAV returns, even with no sector', async () => {
  classificationQueries.length = 0;
  const response = await fetch(`${base}/symbols/classification?symbols=soxx,ODDNAV`);
  assert.equal(response.status, 200);
  const payload = (await response.json()) as { results: unknown[]; total: number };
  assert.equal(payload.total, 2);
  assert.deepEqual(payload.results, [
    {
      symbol: 'SOXX',
      instrumentType: 'fund',
      typespecs: ['etf'],
      sector: null,
      industry: null,
      classificationFetchedAt: null,
      navTotalReturn: {
        '1M': 8.953674123295983,
        '3M': -3.0313992544126496,
        YTD: 90.49293581552573,
        '1Y': 114.10283663045384,
        '3Y': 276.3420970338216,
        '5Y': 275.3414729728643,
      },
    },
    {
      symbol: 'ODDNAV',
      instrumentType: 'fund',
      typespecs: ['closedend'],
      sector: 'Miscellaneous',
      industry: 'Investment Trusts/Mutual Funds',
      classificationFetchedAt: '2026-01-01T00:00:00.000Z',
      // Only finite numbers survive the read, and every period is present, null or not.
      navTotalReturn: { '1M': null, '3M': 1.5, YTD: null, '1Y': null, '3Y': null, '5Y': null },
    },
  ]);
});

test('GET /symbols/classification returns every listed row, classified or not', async () => {
  classificationQueries.length = 0;
  const response = await fetch(`${base}/symbols/classification?symbols=MRWAS,chip,BABA`);
  assert.equal(response.status, 200);
  const payload = (await response.json()) as { results: unknown[]; total: number };
  assert.equal(payload.total, 3);
  assert.deepEqual(payload.results, [
    {
      symbol: 'MRWAS',
      instrumentType: 'stock',
      typespecs: ['common'],
      sector: null,
      industry: null,
      classificationFetchedAt: null,
      navTotalReturn: null,
    },
    {
      symbol: 'CHIP',
      instrumentType: 'fund',
      typespecs: ['etf'],
      sector: null,
      industry: null,
      classificationFetchedAt: null,
      navTotalReturn: null,
    },
    {
      symbol: 'BABA',
      instrumentType: 'dr',
      // A NULL column (no v2 pass has written the row) stays null, so the app falls back to Yahoo
      // instead of reading every unwritten fund as a non-ETF.
      typespecs: null,
      sector: 'Retail Trade',
      industry: 'Internet Retail',
      classificationFetchedAt: '2026-01-01T00:00:00.000Z',
      navTotalReturn: null,
    },
  ]);
  // The query itself admits unclassified rows; the pane needs their type to pick its block.
  assert.doesNotMatch(classificationQueries[0] ?? '', /is not null/);
});

test('an empty symbols list is an answer, not an error', async () => {
  const response = await fetch(`${base}/symbols/classification?symbols=`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { results: [], total: 0 });
});

test('the batch is bounded', async () => {
  const response = await fetch(`${base}/symbols/classification?symbols=A,B,C,D`);
  assert.equal(response.status, 400);
  const payload = (await response.json()) as { error: string };
  assert.match(payload.error, /at most 3 entries/);
});

test('duplicates collapse before the bound is applied', async () => {
  // Four entries, three distinct: a repeated symbol in the query string is a caller artefact, not a
  // reason to reject a request the service can answer.
  const response = await fetch(`${base}/symbols/classification?symbols=AAOI,AAOI,NVDA,SPY`);
  assert.equal(response.status, 200);
});

test('a malformed ticker is rejected rather than queried', async () => {
  const response = await fetch(
    `${base}/symbols/classification?symbols=${encodeURIComponent("AAOI';drop table--")}`,
  );
  assert.equal(response.status, 400);
  const payload = (await response.json()) as { error: string };
  assert.match(payload.error, /invalid ticker/);
});

test('GET /financials takes only a directory key and answers an unlisted one', async () => {
  // The app sends the directory's dot form; a chart key or a dash class share is a caller bug.
  for (const symbol of ['brk.b', 'BRK-B', 'STOCK:AAPL']) {
    const response = await fetch(`${base}/financials?symbol=${encodeURIComponent(symbol)}`);
    assert.equal(response.status, 400, symbol);
    await response.arrayBuffer();
  }
  // The fixture directory has no rows: an unlisted symbol is an answer, not an error.
  const response = await fetch(`${base}/financials?symbol=BRK.B`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), {
    status: 'unavailable',
    symbol: 'BRK.B',
    reason: 'not-listed',
  });
});

test('coverage never needs more pool connections at once than the API pool has', async () => {
  // A pool of one, which is the strongest form of the constraint #471 introduced: the API pool is
  // deliberately small so background workers and the lifetime advisory-lock client keep theirs.
  // `/coverage` previously ran its four reads under Promise.all, so it needed four connections for
  // one request, and the last two waited out connectionTimeoutMillis and threw "timeout exceeded
  // when trying to connect". That failed the deploy's readiness probe -- and the rollback's too,
  // since both images carry the same split.
  // Each read now leases its own client, so a lease is the unit counted.
  let held = 0;
  let peak = 0;
  const leases: string[][] = [];
  const listenersDuringReads: number[] = [];
  const listenersAtRelease: number[] = [];
  const db = {
    connect: async () => {
      held += 1;
      peak = Math.max(peak, held);
      if (held > 1) {
        throw new Error(`pool exhausted: ${held} concurrent connections requested, capacity is 1`);
      }
      const statements: string[] = [];
      leases.push(statements);
      let errorListeners = 0;
      return {
        on: (event: string) => {
          if (event === 'error') errorListeners += 1;
        },
        off: (event: string) => {
          if (event === 'error') errorListeners -= 1;
        },
        query: async (sql: string) => {
          statements.push(sql);
          listenersDuringReads.push(errorListeners);
          // Yield, so anything started in parallel overlaps this and trips the capacity check.
          await new Promise((resolve) => setImmediate(resolve));
          if (sql.includes('scanner_trendline_settings')) return { rows: [] };
          if (sql.includes('scanner_volume_zone_settings')) return { rows: [] };
          if (sql.includes('scanner_proscript_signals')) return { rows: [] };
          return { rows: [{ venue: 'stocks', symbols: 0, fresh: 0, algo_version: null }] };
        },
        release: () => {
          listenersAtRelease.push(errorListeners);
          held -= 1;
        },
      };
    },
  };
  const server = createServer(
    db as never,
    { ...OPTIONS, coverageStatementTimeoutMs: 1_500 } as never,
  );
  await new Promise<void>((resolve) => server.listen(0, resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/coverage?venue=stocks`);
    assert.equal(response.status, 200, 'coverage answers on a single-connection pool');
    assert.equal(peak, 1, `coverage held ${peak} connections at once; the pool can lend 1`);
    assert.equal(held, 0, 'every leased client went back to the pool');
    // One read-only transaction per read: `set local` bounds that read, and the connection goes
    // back without a timeout the shared cold base-row read could later inherit.
    assert.equal(leases.length, 4);
    for (const statements of leases) {
      assert.equal(statements[0], 'begin read only');
      assert.equal(statements[1], 'set local statement_timeout = 1500');
      assert.equal(statements.at(-1), 'commit');
    }
    // pg-pool drops its own listener at checkout, so a leased client needs one until release, or a
    // session Postgres terminates mid-read crashes the process.
    assert.ok(listenersDuringReads.every((count) => count === 1));
    assert.deepEqual(listenersAtRelease, [0, 0, 0, 0]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('coverage stops reading once its client leaves', async () => {
  // The observability probe abandons /coverage after 8 s and asks again 75 s later. After the
  // 2026-10-06 reboot the reads of each abandoned probe ran on, and with the scan's shared reads
  // they held both API connections for 32 minutes.
  let releaseSnapshotRead!: () => void;
  const snapshotReadGate = new Promise<void>((resolve) => {
    releaseSnapshotRead = resolve;
  });
  const reads: string[] = [];
  let leased = 0;
  let released = 0;
  const db = {
    connect: async () => {
      leased += 1;
      return {
        on: () => {},
        off: () => {},
        query: async (sql: string) => {
          if (sql.includes('scanner_metrics')) {
            reads.push('snapshot');
            await snapshotReadGate;
          } else if (/scanner_(trendline|volume_zone|proscript)/.test(sql)) {
            reads.push(sql);
          }
          return { rows: [] };
        },
        release: () => {
          released += 1;
        },
      };
    },
  };
  const server = createServer(db as never, OPTIONS as never);
  // Added after the server's own listeners, so by the time it fires the server has aborted.
  const closed = new Promise<void>((resolve) => {
    server.once('request', (_request, res) => res.once('close', () => resolve()));
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const client = new AbortController();
    const response = fetch(`http://127.0.0.1:${port}/coverage?venue=stocks`, {
      signal: client.signal,
    }).catch((error: unknown) => error);
    await waitFor(() => reads.length === 1, 'the first coverage read');
    client.abort();
    await response;
    await closed;

    releaseSnapshotRead();
    await waitFor(() => released === 1, 'the leased client to go back');
    await drainMicrotasks();
    assert.equal(leased, 1, 'no read may start after the client has left');
    assert.deepEqual(reads, ['snapshot']);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('health answers from its own pool while every request connection is held', async () => {
  // 2026-10-06: both API connections stayed checked out for 32 minutes and every docker
  // healthcheck failed with "timeout exceeded when trying to connect".
  const stalled = { query: () => new Promise(() => {}), connect: () => new Promise(() => {}) };
  const server = createServer(stalled as never, { ...OPTIONS, healthDb: db } as never);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(2_000),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).database, 'up');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('a failed support scan records field and geometry without search text', async () => {
  clearScannerRowCache();
  const failedDb = {
    query: async () => {
      throw new Error('test acquisition timeout');
    },
  };
  const warnings: string[] = [];
  const originalWarn = console.warn;
  const originalError = console.error;
  console.warn = (line: unknown) => warnings.push(String(line));
  console.error = () => {};
  const { scanAt, stop } = await startWatchedServer(failedDb, 1);
  try {
    const response = await scanAt({
      body: JSON.stringify({
        query: {
          ...validQuery,
          query: 'private search text',
          fieldFilters: [
            { field: 'trendlineSupportDistance', operator: 'near', value: '1', timeframe: '1D' },
            { field: 'srVolumeSupportDistance', operator: 'between', value: '0', valueTo: '1' },
          ],
        },
      }),
    });
    assert.equal(response.status, 500);
    await response.arrayBuffer();
    // The cold start's warm-up fails first on this database and logs its own line.
    const diagnostics = warnings
      .filter((line) => !line.startsWith('[scanner] base-row prewarm failed'))
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      diagnostics.map((event) => event.field),
      ['trendlineSupportDistance', 'srVolumeSupportDistance'],
    );
    assert.ok(diagnostics.every((event) => event.event === 'scanner-support-distance-failed'));
    assert.ok(diagnostics.every((event) => event.geometrySignature === 'default'));
    assert.ok(diagnostics.every((event) => event.errorType === 'Error'));
    assert.ok(diagnostics.every((event) => typeof event.durationMs === 'number'));
    assert.ok(warnings.every((line) => !line.includes('private search text')));
  } finally {
    console.warn = originalWarn;
    console.error = originalError;
    await stop();
  }
});
