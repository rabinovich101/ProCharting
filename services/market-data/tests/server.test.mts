import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { test } from 'node:test';
import { Readable } from 'node:stream';

import {
  BACKTEST_CREATE_MAX_BODY_BYTES,
  CANDLE_BATCH_MAX_BODY_BYTES,
  CANDLE_BATCH_MAX_SYMBOLS,
  INDICATOR_COMPILE_MAX_BODY_BYTES,
  createServer,
} from '../src/server.ts';
import {
  PythonRunnerUnavailableError,
  PythonStrategyValidationError,
  type PythonIndicatorCompiler,
} from '../src/python-runner.ts';
import { settledCandleBatchEndTime } from '../src/candle-batch-settlement.ts';
import {
  BacktestCapacityError,
  BacktestConflictError,
  BacktestDependencyError,
  type BacktestApi,
  type BacktestRunResource,
} from '../src/backtests.ts';
import type { Db } from '../src/db.ts';
import { toBreadthMembership } from '../src/breadth.ts';
import {
  ProScriptScreenValidationError,
  type ProScriptScreenApi,
} from '../src/proscript-screen.ts';

const backtestRun = (): BacktestRunResource => ({
  id: '11111111-1111-4111-8111-111111111111',
  scope: 'selected',
  status: 'queued',
  strategyLanguage: 'proscript',
  strategyHash: 'a'.repeat(64),
  engineVersion: 'proscript-v1',
  timeframe: '1d',
  requestedBars: 100,
  asOf: 1_700_000_000_000,
  universeVersion: 'us-test',
  progress: { total: 2, completed: 0, succeeded: 0, failed: 0 },
  summary: null,
  cancellationRequested: false,
  error: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  startedAt: null,
  completedAt: null,
});

test('backtest queue capacity is exposed as a retryable 429', async () => {
  const backtests = {
    universe: () => assert.fail('not used'),
    create: async () => {
      throw new BacktestCapacityError('The selected-symbol backtest queue is full.');
    },
    get: async () => assert.fail('not used'),
    results: async () => assert.fail('not used'),
    trades: async () => assert.fail('not used'),
    cancel: async () => assert.fail('not used'),
  } as unknown as BacktestApi;
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const server = createServer(db, { backtests });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}/backtests`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('retry-after'), '30');
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('Python compiler outages are exposed as a retryable 503', async () => {
  const backtests = {
    universe: () => assert.fail('not used'),
    create: async () => {
      throw new BacktestDependencyError('Python strategy validation service is unavailable.');
    },
    get: async () => assert.fail('not used'),
    results: async () => assert.fail('not used'),
    trades: async () => assert.fail('not used'),
    cancel: async () => assert.fail('not used'),
  } as unknown as BacktestApi;
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const server = createServer(db, { backtests });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}/backtests`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('retry-after'), '30');
    assert.deepEqual(await response.json(), {
      error: 'Python strategy validation service is unavailable.',
    });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('backtest create bodies are rejected at the service boundary before parsing or admission', async () => {
  let createCalls = 0;
  const backtests = {
    universe: () => assert.fail('not used'),
    create: async () => {
      createCalls += 1;
      return backtestRun();
    },
  } as unknown as BacktestApi;
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const server = createServer(db, { backtests });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}/backtests`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'x'.repeat(BACKTEST_CREATE_MAX_BODY_BYTES + 1),
    });
    assert.equal(response.status, 413);
    assert.match(String(((await response.json()) as { error?: unknown }).error), /131,072 bytes/);
    assert.equal(createCalls, 0);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('health fails when the configured Python compiler cannot complete a real compile', async () => {
  let pythonReady = false;
  let databaseHealthChecks = 0;
  let pythonHealthChecks = 0;
  const backtests = {
    pythonReady: async () => {
      pythonHealthChecks += 1;
      return pythonReady;
    },
  } as unknown as BacktestApi;
  const db = {
    query: async (text: string) => {
      databaseHealthChecks += 1;
      return text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: true,
                candle_revision_triggers_ready: true,
                series_revision_triggers_ready: true,
                breadth_marks_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] };
    },
  } as unknown as Db;
  const server = createServer(db, { backtests });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const live = await fetch(`${origin}/live`);
    assert.equal(live.status, 200);
    assert.deepEqual(await live.json(), { ok: true });
    assert.equal(databaseHealthChecks, 0);
    assert.equal(pythonHealthChecks, 0);

    const unhealthy = await fetch(`${origin}/health`);
    assert.equal(unhealthy.status, 503);
    assert.deepEqual(await unhealthy.json(), { ok: false, db: 'up', python: 'down' });

    pythonReady = true;
    const healthy = await fetch(`${origin}/health`);
    assert.equal(healthy.status, 200);
    assert.deepEqual(await healthy.json(), { ok: true, db: 'up', python: 'up' });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('nonempty external ingest clears unavailability without changing certified bounds', async () => {
  const queries: Array<{ text: string; values: unknown[] | undefined }> = [];
  const db = {
    query: async (text: string, values?: unknown[]) => {
      queries.push({ text, values });
      return { rowCount: 1, rows: [] };
    },
  } as unknown as Db;
  const server = createServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        venue: 'stocks',
        symbol: 'aapl',
        interval: '1d',
        candles: [[1_700_000_000_000, 100, 102, 99, 101, 0]],
      }),
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { upserted: 1 });
    assert.equal(queries.length, 2);
    assert.match(queries[0]!.text, /insert into public\.market_candles/);
    assert.deepEqual(queries[0]!.values?.[9], ['external']);
    assert.match(queries[1]!.text, /set unavailable_until = null/);
    assert.deepEqual(queries[1]!.values, ['stocks', 'AAPL', '1d']);
    assert.doesNotMatch(queries[1]!.text, /oldest_time\s*=/);
    assert.doesNotMatch(queries[1]!.text, /newest_time\s*=/);
    assert.doesNotMatch(queries[1]!.text, /tail_cursor\s*=/);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('external ingest rejects an invalid row instead of silently storing a partial batch', async () => {
  let queryCount = 0;
  const db = {
    query: async () => {
      queryCount += 1;
      return { rowCount: 1, rows: [] };
    },
  } as unknown as Db;
  const server = createServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}/ingest`;
    const request = (candles: unknown[]) =>
      fetch(base, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ venue: 'stocks', symbol: 'AAPL', interval: '1d', candles }),
      });

    const mixedResponse = await request([
      [1_700_000_000_000, 100, 102, 99, 101, 0],
      [1_700_086_400_000, 100, 102, 99, 101, -1],
    ]);
    assert.equal(mixedResponse.status, 400);
    assert.match(
      ((await mixedResponse.json()) as { error: string }).error,
      /candles\[1\].*volume must be finite/,
    );

    const envelopeResponse = await request([[1_700_000_000_000, 100, 100, 99, 101, 0]]);
    assert.equal(envelopeResponse.status, 400);
    assert.match(
      ((await envelopeResponse.json()) as { error: string }).error,
      /high must be greater than or equal/,
    );

    const coercedResponse = await request([['1700000000000', 100, 102, 99, 101, 0]]);
    assert.equal(coercedResponse.status, 400);
    assert.match(
      ((await coercedResponse.json()) as { error: string }).error,
      /time must be a safe integer greater than 0/,
    );
    assert.equal(queryCount, 0);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('v2 candle batches preserve settled tails while v1 stays rollout-compatible', async () => {
  const endTime = 1_700_003_600_000;
  const asOf = 1_700_000_000_000;
  const olderTime = asOf - 3_600_000;
  const queries: Array<{ text: string; values: unknown[] | undefined }> = [];
  const db = {
    query: async (text: string, values?: unknown[]) => {
      queries.push({ text, values });
      if (text.includes('group by time')) {
        return { rowCount: 1, rows: [{ time: asOf, coverage: 3 }] };
      }
      if (text.includes('select requested.symbol, candle.time')) {
        if (values?.[3] === asOf) {
          return {
            rowCount: 6,
            rows: [
              {
                symbol: 'MSFT',
                time: olderTime,
                open: 398,
                high: 402,
                low: 397,
                close: 400,
                volume: 10,
              },
              {
                symbol: 'MSFT',
                time: asOf,
                open: 400,
                high: 404,
                low: 399,
                close: 403,
                volume: 12,
              },
              {
                symbol: 'AAPL',
                time: olderTime,
                open: 200,
                high: 202,
                low: 199,
                close: 201,
                volume: 20,
              },
              {
                symbol: 'AAPL',
                time: asOf,
                open: 201,
                high: 204,
                low: 200,
                close: 203,
                volume: 22,
              },
              {
                symbol: 'IBM',
                time: olderTime,
                open: 150,
                high: 153,
                low: 149,
                close: 152,
                volume: 30,
              },
              {
                symbol: 'IBM',
                time: asOf,
                open: 152,
                high: 155,
                low: 151,
                close: 154,
                volume: 32,
              },
            ],
          };
        }
        return {
          rowCount: 6,
          rows: [
            {
              symbol: 'MSFT',
              time: asOf,
              open: 400,
              high: 404,
              low: 399,
              close: 403,
              volume: 12,
            },
            {
              symbol: 'MSFT',
              time: endTime,
              open: 403,
              high: 407,
              low: 402,
              close: 406,
              volume: 14,
            },
            {
              symbol: 'AAPL',
              time: olderTime,
              open: 200,
              high: 202,
              low: 199,
              close: 201,
              volume: 20,
            },
            {
              symbol: 'AAPL',
              time: asOf,
              open: 201,
              high: 204,
              low: 200,
              close: 203,
              volume: 22,
            },
            {
              symbol: 'IBM',
              time: olderTime,
              open: 150,
              high: 153,
              low: 149,
              close: 152,
              volume: 30,
            },
            {
              symbol: 'IBM',
              time: asOf,
              open: 152,
              high: 155,
              low: 151,
              close: 154,
              volume: 32,
            },
          ],
        };
      }
      return assert.fail(`Unexpected query: ${text}`);
    },
  } as unknown as Db;
  const server = createServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const endpoint = `http://127.0.0.1:${address.port}/candles/batch`;
    const body = JSON.stringify({
      venue: 'stocks',
      symbols: [' msft ', 'aapl', 'ibm'],
      interval: '1h',
      limit: 2,
      endTime,
    });
    const response = await fetch(`${endpoint}/v2`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), {
      venue: 'stocks',
      interval: '1h',
      asOf,
      coverage: 2,
      requested: 3,
      series: [
        {
          symbol: 'MSFT',
          latestTime: endTime,
          candles: [
            [asOf, 400, 404, 399, 403, 12],
            [endTime, 403, 407, 402, 406, 14],
          ],
        },
        {
          symbol: 'AAPL',
          latestTime: asOf,
          candles: [
            [olderTime, 200, 202, 199, 201, 20],
            [asOf, 201, 204, 200, 203, 22],
          ],
        },
        {
          symbol: 'IBM',
          latestTime: asOf,
          candles: [
            [olderTime, 150, 153, 149, 152, 30],
            [asOf, 152, 155, 151, 154, 32],
          ],
        },
      ],
    });
    assert.equal(queries.length, 1);
    assert.deepEqual(queries[0]!.values, ['stocks', ['MSFT', 'AAPL', 'IBM'], '1h', endTime, 2]);

    const legacyResponse = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    assert.equal(legacyResponse.status, 200);
    assert.deepEqual(await legacyResponse.json(), {
      venue: 'stocks',
      interval: '1h',
      asOf,
      coverage: 3,
      requested: 3,
      series: [
        {
          symbol: 'MSFT',
          latestTime: asOf,
          candles: [
            [olderTime, 398, 402, 397, 400, 10],
            [asOf, 400, 404, 399, 403, 12],
          ],
        },
        {
          symbol: 'AAPL',
          latestTime: asOf,
          candles: [
            [olderTime, 200, 202, 199, 201, 20],
            [asOf, 201, 204, 200, 203, 22],
          ],
        },
        {
          symbol: 'IBM',
          latestTime: asOf,
          candles: [
            [olderTime, 150, 153, 149, 152, 30],
            [asOf, 152, 155, 151, 154, 32],
          ],
        },
      ],
    });
    assert.equal(queries.length, 3);
    assert.deepEqual(queries[1]!.values, ['stocks', ['MSFT', 'AAPL', 'IBM'], '1h', endTime]);
    assert.deepEqual(queries[2]!.values, ['stocks', ['MSFT', 'AAPL', 'IBM'], '1h', asOf, 2]);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('live candle batch cutoffs exclude forming US-session and calendar-period rows', () => {
  const summerNow = Date.UTC(2026, 7, 21, 18);
  assert.equal(
    settledCandleBatchEndTime('1h', summerNow, summerNow),
    Date.UTC(2026, 7, 21, 16, 30),
    'the forming 13:30 New York hourly row is excluded until its settlement delay passes',
  );
  assert.equal(
    settledCandleBatchEndTime('4h', Date.UTC(2026, 7, 21, 20, 30), Date.UTC(2026, 7, 21, 20, 30)),
    Date.UTC(2026, 7, 21, 16),
    'UTC-floored 4h rows settle against the last regular-session source candle',
  );

  const winterNow = Date.UTC(2026, 0, 5, 17);
  assert.equal(
    settledCandleBatchEndTime('1h', winterNow, winterNow),
    Date.UTC(2026, 0, 5, 15, 30),
    'winter settlement uses the New York EST offset',
  );

  const wednesday = Date.UTC(2026, 7, 19, 18);
  assert.equal(
    settledCandleBatchEndTime('1w', wednesday, wednesday),
    Date.UTC(2026, 7, 17) - 1,
    'the current weekly row is excluded until the Friday session settles',
  );
  assert.equal(
    settledCandleBatchEndTime('1M', wednesday, wednesday),
    Date.UTC(2026, 7, 1) - 1,
    'the current monthly row is excluded until its final regular session settles',
  );
  assert.equal(
    settledCandleBatchEndTime('1w', Date.UTC(2026, 7, 21, 20, 16), Date.UTC(2026, 7, 21, 20, 16)),
    Date.UTC(2026, 7, 21, 20),
    'the weekly row becomes stable after the Friday close settles',
  );
  assert.equal(
    settledCandleBatchEndTime('1w', Date.UTC(2026, 7, 22, 12), Date.UTC(2026, 7, 22, 12)),
    Date.UTC(2026, 7, 21, 20),
    'the completed weekly row remains stable over the weekend',
  );
  assert.equal(
    settledCandleBatchEndTime('1M', Date.UTC(2026, 7, 31, 20, 16), Date.UTC(2026, 7, 31, 20, 16)),
    Date.UTC(2026, 7, 31, 20),
    'the monthly row becomes stable after its final regular session settles',
  );
  assert.equal(
    settledCandleBatchEndTime('1M', Date.UTC(2026, 7, 31, 22), Date.UTC(2026, 7, 31, 22)),
    Date.UTC(2026, 7, 31, 20),
    'the completed monthly row remains pinned to its final regular-session close',
  );

  const historicalEnd = Date.UTC(2025, 0, 15, 12, 34);
  assert.equal(
    settledCandleBatchEndTime('1h', historicalEnd, summerNow),
    historicalEnd,
    'an explicitly historical inclusive end remains unchanged',
  );
});

test('candle batches make an empty cohort explicit without a second database read', async () => {
  let queryCount = 0;
  const db = {
    query: async () => {
      queryCount += 1;
      return { rowCount: 0, rows: [] };
    },
  } as unknown as Db;
  const server = createServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}/candles/batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        venue: 'indices',
        symbols: ['^gspc', '^ixic'],
        interval: '1d',
        limit: 500,
        endTime: 1_700_000_000_000,
      }),
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      venue: 'indices',
      interval: '1d',
      asOf: null,
      coverage: 0,
      requested: 2,
      series: [
        { symbol: '^GSPC', latestTime: null, candles: [] },
        { symbol: '^IXIC', latestTime: null, candles: [] },
      ],
    });
    assert.equal(queryCount, 1);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('candle batch validation and body limits reject requests before database access', async () => {
  let queryCount = 0;
  const db = {
    query: async () => {
      queryCount += 1;
      return { rowCount: 0, rows: [] };
    },
  } as unknown as Db;
  const server = createServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const endpoint = `http://127.0.0.1:${address.port}/candles/batch`;
    const valid = {
      venue: 'stocks',
      symbols: ['AAPL'],
      interval: '1d',
      limit: 250,
      endTime: 1_700_000_000_000,
    };
    const invalidBodies: unknown[] = [
      [],
      { ...valid, venue: 'crypto' },
      { ...valid, interval: '2h' },
      { ...valid, symbols: 'AAPL' },
      { ...valid, symbols: [] },
      { ...valid, symbols: ['AAPL', ' aapl '] },
      { ...valid, symbols: ['BAD SYMBOL'] },
      {
        ...valid,
        symbols: Array.from({ length: CANDLE_BATCH_MAX_SYMBOLS + 1 }, (_, index) => `T${index}`),
      },
      {
        ...valid,
        symbols: Array.from({ length: CANDLE_BATCH_MAX_SYMBOLS }, (_, index) => `W${index}`),
        limit: 251,
      },
      { ...valid, limit: 0 },
      { ...valid, limit: 501 },
      { ...valid, limit: 1.5 },
      { ...valid, endTime: 123 },
      { ...valid, endTime: String(valid.endTime) },
      { ...valid, extra: true },
    ];

    for (const body of invalidBodies) {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body).slice(0, 120)}`);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.equal(typeof ((await response.json()) as { error?: unknown }).error, 'string');
    }

    const malformed = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    });
    assert.equal(malformed.status, 400);
    assert.deepEqual(await malformed.json(), { error: 'Invalid JSON body.' });

    const oversized = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'x'.repeat(CANDLE_BATCH_MAX_BODY_BYTES + 1),
    });
    assert.equal(oversized.status, 413);
    assert.match(String(((await oversized.json()) as { error?: unknown }).error), /65,536 bytes/);
    assert.equal(queryCount, 0);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('candle batch database failures return a cache-disabled 502', async () => {
  let queryCount = 0;
  const db = {
    query: async () => {
      queryCount += 1;
      throw new Error('database unavailable');
    },
  } as unknown as Db;
  const server = createServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}/candles/batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        venue: 'stocks',
        symbols: ['AAPL'],
        interval: '1d',
        limit: 250,
        endTime: 1_700_000_100_000,
      }),
    });

    assert.equal(response.status, 502);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), { error: 'Failed to read candle batch.' });
    assert.equal(queryCount, 1);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('candle batch reads deduplicate identical work and cap distinct in-flight queries', async () => {
  let queryCount = 0;
  let markFourStarted!: () => void;
  let releaseReads!: () => void;
  const fourStarted = new Promise<void>((resolve) => {
    markFourStarted = resolve;
  });
  const released = new Promise<void>((resolve) => {
    releaseReads = resolve;
  });
  const db = {
    query: async () => {
      queryCount += 1;
      if (queryCount === 4) markFourStarted();
      await released;
      return { rowCount: 0, rows: [] };
    },
  } as unknown as Db;
  const server = createServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const endpoint = `http://127.0.0.1:${address.port}/candles/batch`;
    const request = (symbol: string) =>
      fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          venue: 'stocks',
          symbols: [symbol],
          interval: '1d',
          limit: 250,
          endTime: 1_700_000_000_000,
        }),
      });

    const active = [
      request('AAPL'),
      request('AAPL'),
      request('MSFT'),
      request('NVDA'),
      request('TSLA'),
    ];
    await fourStarted;
    const busy = await request('META');
    assert.equal(busy.status, 429);
    assert.equal(busy.headers.get('retry-after'), '2');
    assert.deepEqual(await busy.json(), {
      error: 'The candle batch reader is busy. Retry shortly.',
    });

    releaseReads();
    const responses = await Promise.all(active);
    assert.deepEqual(
      responses.map((response) => response.status),
      [200, 200, 200, 200, 200],
    );
    assert.equal(queryCount, 4, 'the identical AAPL request shares one database read');
  } finally {
    releaseReads();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test(
  'disconnecting a candles client aborts the in-flight upstream request',
  { timeout: 3_000 },
  async () => {
    const originalFetch = globalThis.fetch;
    let upstreamCalls = 0;
    let markStarted!: () => void;
    let markAborted!: () => void;
    const upstreamStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const upstreamAborted = new Promise<void>((resolve) => {
      markAborted = resolve;
    });

    globalThis.fetch = ((_input, init) => {
      upstreamCalls += 1;
      markStarted();
      const signal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        if (!signal) {
          reject(new Error('Expected an upstream abort signal.'));
          return;
        }
        const rejectAbort = () => {
          markAborted();
          reject(signal.reason);
        };
        if (signal.aborted) rejectAbort();
        else signal.addEventListener('abort', rejectAbort, { once: true });
      });
    }) as typeof fetch;

    const db = {
      query: async () => ({ rowCount: 0, rows: [] }),
    } as unknown as Db;
    const server = createServer(db);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    let clientRequest: http.ClientRequest | null = null;

    try {
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      clientRequest = http.get(
        `http://127.0.0.1:${address.port}/candles?venue=indices&symbol=%5EGSPC&interval=1d&limit=10`,
      );
      clientRequest.on('error', () => {
        // Expected when the test intentionally disconnects before a response.
      });

      await upstreamStarted;
      clientRequest.destroy();
      await upstreamAborted;
      assert.equal(upstreamCalls, 1, 'disconnect cancellation must not start an upstream retry');
    } finally {
      clientRequest?.destroy();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      globalThis.fetch = originalFetch;
    }
  },
);

test('backtest HTTP routes expose the documented universe/job/results/trades/export/cancel contract', async () => {
  const calls: Array<{ name: string; value: unknown }> = [];
  const run = backtestRun();
  const backtests: BacktestApi = {
    universe: (query, offset, limit) => {
      calls.push({ name: 'universe', value: { query, offset, limit } });
      return {
        version: 'us-test',
        hash: 'b'.repeat(64),
        total: 2,
        filteredTotal: 1,
        offset,
        limit,
        nextOffset: null,
        symbols: [{ symbol: 'AAPL', name: 'AAPL', exchange: 'US' }],
      };
    },
    create: async (value) => {
      calls.push({ name: 'create', value });
      return run;
    },
    get: async (id) => {
      calls.push({ name: 'get', value: id });
      return run;
    },
    results: async (id, offset, limit, query, status, sort, direction) => {
      calls.push({ name: 'results', value: { id, offset, limit, query, status, sort, direction } });
      return {
        runId: id,
        total: 1,
        query: query ?? '',
        statusFilter: status ?? null,
        sort: sort ?? null,
        direction: direction ?? 'asc',
        offset,
        limit,
        nextOffset: null,
        results: [
          {
            ordinal: 1,
            symbol: 'MSFT',
            status: 'queued',
            barsUsed: 0,
            historyStart: null,
            historyEnd: null,
            metrics: null,
            error: null,
          },
        ],
      };
    },
    trades: async (id, offset, limit, query, sort, direction) => {
      calls.push({ name: 'trades', value: { id, offset, limit, query, sort, direction } });
      return {
        runId: id,
        total: 0,
        query: query ?? '',
        sort: sort ?? null,
        direction: direction ?? 'asc',
        offset,
        limit,
        nextOffset: null,
        trades: [],
      };
    },
    exportReport: async (id, format, signal) => {
      calls.push({ name: 'export', value: { format, id } });
      assert.equal(signal.aborted, false);
      return {
        contentType: 'text/csv; charset=utf-8',
        filename: `procharting-backtest-${id}-2026-08-08.csv`,
        stream: Readable.from(['record_type,run_id\r\n', `report,${id}\r\n`]),
      };
    },
    validateExport: async (id, signal) => {
      calls.push({ name: 'validateExport', value: id });
      assert.equal(signal.aborted, false);
    },
    cancel: async (id) => {
      calls.push({ name: 'cancel', value: id });
      return { ...run, cancellationRequested: true };
    },
  };
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const server = createServer(db, { backtests });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;

    const universeResponse = await fetch(`${base}/backtests/universe?q=app&offset=0&limit=25`);
    assert.equal(universeResponse.status, 200);
    assert.equal(universeResponse.headers.get('etag'), `"${'b'.repeat(64)}"`);
    assert.equal(((await universeResponse.json()) as { symbols: unknown[] }).symbols.length, 1);

    const createResponse = await fetch(`${base}/backtests`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: 'selected', symbols: ['AAPL'] }),
    });
    assert.equal(createResponse.status, 202);
    assert.equal(((await createResponse.json()) as { status: string }).status, 'queued');

    const statusResponse = await fetch(`${base}/backtests/${run.id}`);
    assert.equal(statusResponse.status, 200);

    const resultsResponse = await fetch(
      `${base}/backtests/${run.id}/results?offset=0&limit=50&query=ms&status=queued`,
    );
    assert.equal(resultsResponse.status, 200);
    const resultsBody = (await resultsResponse.json()) as { query: string; statusFilter: string };
    assert.equal(resultsBody.query, 'ms');
    assert.equal(resultsBody.statusFilter, 'queued');

    const sortedResults = await fetch(
      `${base}/backtests/${run.id}/results?sort=netReturnPercent&direction=desc`,
    );
    assert.equal(sortedResults.status, 200);
    const sortedBody = (await sortedResults.json()) as { sort: string; direction: string };
    assert.equal(sortedBody.sort, 'netReturnPercent');
    assert.equal(sortedBody.direction, 'desc');
    assert.deepEqual(calls.at(-1)!.value, {
      id: run.id,
      offset: 0,
      limit: 100,
      query: '',
      status: null,
      sort: 'netReturnPercent',
      direction: 'desc',
    });

    const tradesResponse = await fetch(
      `${base}/backtests/${run.id}/trades?offset=25&limit=10&query=aa&sort=netPnl&direction=desc`,
    );
    assert.equal(tradesResponse.status, 200);
    const tradesBody = (await tradesResponse.json()) as {
      runId: string;
      total: number;
      query: string;
      sort: string | null;
      direction: string;
      offset: number;
      limit: number;
      nextOffset: number | null;
      trades: unknown[];
    };
    assert.deepEqual(tradesBody, {
      runId: run.id,
      total: 0,
      query: 'aa',
      sort: 'netPnl',
      direction: 'desc',
      offset: 25,
      limit: 10,
      nextOffset: null,
      trades: [],
    });

    // An unsorted request stays unsorted: no implicit column, ascending default.
    const unsortedResponse = await fetch(`${base}/backtests/${run.id}/trades`);
    assert.equal(unsortedResponse.status, 200);
    const unsortedBody = (await unsortedResponse.json()) as {
      sort: string | null;
      direction: string;
    };
    assert.equal(unsortedBody.sort, null);
    assert.equal(unsortedBody.direction, 'asc');

    const preflightResponse = await fetch(`${base}/backtests/${run.id}/export/csv?preflight=1`);
    assert.equal(preflightResponse.status, 200);
    assert.deepEqual(await preflightResponse.json(), { available: true });

    const exportResponse = await fetch(`${base}/backtests/${run.id}/export/csv`);
    assert.equal(exportResponse.status, 200);
    assert.equal(exportResponse.headers.get('cache-control'), 'private, no-store');
    assert.equal(exportResponse.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(exportResponse.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(
      exportResponse.headers.get('content-disposition'),
      `attachment; filename="procharting-backtest-${run.id}-2026-08-08.csv"`,
    );
    assert.equal(await exportResponse.text(), `record_type,run_id\r\nreport,${run.id}\r\n`);

    const cancelResponse = await fetch(`${base}/backtests/${run.id}/cancel`, { method: 'POST' });
    assert.equal(cancelResponse.status, 202);
    assert.equal(
      ((await cancelResponse.json()) as { cancellationRequested: boolean }).cancellationRequested,
      true,
    );

    assert.deepEqual(
      calls.map((call) => call.name),
      [
        'universe',
        'create',
        'get',
        'results',
        'results',
        'trades',
        'trades',
        'validateExport',
        'export',
        'cancel',
      ],
    );
    assert.deepEqual(calls[3]!.value, {
      id: run.id,
      offset: 0,
      limit: 50,
      query: 'ms',
      status: 'queued',
      sort: null,
      direction: 'asc',
    });
    assert.deepEqual(calls[5]!.value, {
      id: run.id,
      offset: 25,
      limit: 10,
      query: 'aa',
      sort: 'netPnl',
      direction: 'desc',
    });
    assert.deepEqual(calls[6]!.value, {
      id: run.id,
      offset: 0,
      limit: 100,
      query: '',
      sort: null,
      direction: 'asc',
    });
    assert.equal(calls[7]!.value, run.id);
    assert.deepEqual(calls[8]!.value, {
      format: 'csv',
      id: run.id,
    });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('backtest routes reject invalid filters and surface admission conflicts', async () => {
  const backtests = {
    universe: () => assert.fail('invalid page must not reach the API'),
    create: async () => {
      throw new BacktestConflictError('Another full-universe backtest is already active.');
    },
    get: async () => backtestRun(),
    results: async () => assert.fail('invalid filter must not reach the API'),
    trades: async () => assert.fail('invalid filter must not reach the API'),
    exportReport: async () => {
      throw new BacktestConflictError('Backtest report is still running.');
    },
    validateExport: async () => {
      throw new BacktestConflictError('Backtest report is still running.');
    },
    cancel: async () => backtestRun(),
  } as unknown as BacktestApi;
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const server = createServer(db, { backtests });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    assert.equal((await fetch(`${base}/backtests/universe?limit=999`)).status, 400);
    assert.equal(
      (await fetch(`${base}/backtests/${backtestRun().id}/results?status=done`)).status,
      400,
    );
    assert.equal(
      (await fetch(`${base}/backtests/${backtestRun().id}/results?sort=netProfitPercent`)).status,
      400,
    );
    assert.equal(
      (
        await fetch(
          `${base}/backtests/${backtestRun().id}/results?sort=netReturnPercent&direction=sideways`,
        )
      ).status,
      400,
    );
    assert.equal((await fetch(`${base}/backtests/${backtestRun().id}/trades?limit=0`)).status, 400);
    assert.equal(
      (await fetch(`${base}/backtests/${backtestRun().id}/trades?query=${'x'.repeat(65)}`)).status,
      400,
    );
    // A sort the service quietly dropped would page the caller through the
    // ledger in an order it is not displaying, so unknown columns are refused.
    assert.equal(
      (await fetch(`${base}/backtests/${backtestRun().id}/trades?sort=grossPnl`)).status,
      400,
    );
    assert.equal(
      (await fetch(`${base}/backtests/${backtestRun().id}/trades?sort=netPnl&direction=up`)).status,
      400,
    );
    const unavailableExport = await fetch(
      `${base}/backtests/${backtestRun().id}/export/pdf?preflight=1`,
    );
    assert.equal(unavailableExport.status, 409);
    assert.deepEqual(await unavailableExport.json(), {
      error: 'Backtest report is still running.',
    });
    const conflict = await fetch(`${base}/backtests`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(conflict.status, 409);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('the ProScript screen route is bounded, read-only JSON with validation errors', async () => {
  const calls: unknown[] = [];
  const proscriptScreens: ProScriptScreenApi = {
    scan: async (input) => {
      calls.push(input);
      if (input.source === 'broken') {
        throw new ProScriptScreenValidationError('Line 1: invalid strategy.');
      }
      return {
        title: 'MCP screen',
        signal: 'enterLong',
        timeframe: '1d',
        requestedBars: 300,
        asOf: 1_700_000_000_000,
        universeSize: 2,
        coverage: { withHistory: 2, atAsOf: 2, evaluated: 2, insufficientBars: 0, failed: 0 },
        matched: 1,
        offset: 0,
        limit: 25,
        nextOffset: null,
        sortBy: 'symbol',
        direction: 'asc',
        series: ['FAST'],
        rows: [
          {
            symbol: 'AAPL',
            time: 1_700_000_000_000,
            matchingRuleLines: [2],
            values: { close: 190, FAST: 185 },
          },
        ],
      };
    },
  };
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const server = createServer(db, {
    backtests: {} as BacktestApi,
    proscriptScreens,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    const response = await fetch(`${base}/screens/proscript`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'strategy "MCP screen"\nenter long when close > 0' }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(((await response.json()) as { matched: number }).matched, 1);
    assert.equal(calls.length, 1);

    const invalid = await fetch(`${base}/screens/proscript`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'broken' }),
    });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: 'Line 1: invalid strategy.' });

    const malformed = await fetch(`${base}/screens/proscript`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '[]',
    });
    assert.equal(malformed.status, 400);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

const withServer = async (
  options: Parameters<typeof createServer>[1],
  run: (origin: string) => Promise<void>,
): Promise<void> => {
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const server = createServer(db, options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
};

test('indicator compile returns the lowered ProScript with its title and pane', async () => {
  let received: string | null = null;
  const indicators: PythonIndicatorCompiler = {
    compileIndicator: async (source) => {
      received = source;
      return {
        version: 1,
        source: 'indicator "Ribbon"\noverlay = true\nfast = ema(close, 9)\nplot fast',
        title: 'Ribbon',
        pane: 'price',
        series: [],
        plots: [],
      };
    },
  };

  await withServer({ indicators }, async (origin) => {
    const response = await fetch(`${origin}/indicators/compile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'indicator("Ribbon")' }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), {
      proscriptSource: 'indicator "Ribbon"\noverlay = true\nfast = ema(close, 9)\nplot fast',
      title: 'Ribbon',
      pane: 'price',
    });
  });

  assert.equal(received, 'indicator("Ribbon")');
});

test('indicator compile reports a source error as a 400 the editor can show', async () => {
  const indicators: PythonIndicatorCompiler = {
    compileIndicator: async () => {
      throw new PythonStrategyValidationError('Line 3: Add at least one plot() statement.');
    },
  };

  await withServer({ indicators }, async (origin) => {
    const response = await fetch(`${origin}/indicators/compile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'indicator("Ribbon")' }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: 'Line 3: Add at least one plot() statement.',
    });
  });
});

test('indicator compile reports a runner outage as a 503', async () => {
  const indicators: PythonIndicatorCompiler = {
    compileIndicator: async () => {
      throw new PythonRunnerUnavailableError('Python source validation service is unavailable.');
    },
  };

  await withServer({ indicators }, async (origin) => {
    const response = await fetch(`${origin}/indicators/compile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'indicator("Ribbon")' }),
    });
    assert.equal(response.status, 503);
  });
});

test('indicator compile is unavailable when no Python runner is configured', async () => {
  await withServer({}, async (origin) => {
    const response = await fetch(`${origin}/indicators/compile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'indicator("Ribbon")' }),
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: 'Python indicator compilation is not configured.',
    });
  });
});

test('indicator compile rejects a body without a string source', async () => {
  const indicators: PythonIndicatorCompiler = {
    compileIndicator: async () => assert.fail('must not reach the compiler'),
  };

  await withServer({ indicators }, async (origin) => {
    for (const body of ['{}', '[]', JSON.stringify({ source: 12 }), 'not json']) {
      const response = await fetch(`${origin}/indicators/compile`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      assert.equal(response.status, 400, body);
    }
  });
});

test('indicator compile bounds the request body', async () => {
  const indicators: PythonIndicatorCompiler = {
    compileIndicator: async () => assert.fail('must not reach the compiler'),
  };

  await withServer({ indicators }, async (origin) => {
    const response = await fetch(`${origin}/indicators/compile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'x'.repeat(INDICATOR_COMPILE_MAX_BODY_BYTES + 1) }),
    });
    assert.equal(response.status, 413);
  });
});

test('GET /candles answers the page before a 1970 inception with an empty 200, and logs every rejection', async () => {
  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const alpacaKeys = [
    'ALPACA_API_KEY',
    'ALPACA_API_KEY_ID',
    'ALPACA_SECRET_KEY',
    'ALPACA_API_SECRET_KEY',
  ] as const;
  const originalAlpacaValues = new Map(alpacaKeys.map((key) => [key, process.env[key]] as const));
  for (const key of alpacaKeys) delete process.env[key];

  // Every listing older than 1970 is stored from Yahoo's first bar after period1=0: IBM's 1d
  // series starts 1970-01-02T14:30Z and its 1M series at 1970-01-01T05:00Z. Its 1w series starts
  // 1970-01-05T05:00Z, because a 1wk request starts on a Monday (period1=0 is a Thursday, and
  // Yahoo then keys every week on Thursday). The app's pagers ask for `firstBar - 1` next, which
  // is where their history ends.
  const firstDailyTime = Date.UTC(1970, 0, 2, 14, 30);
  const firstPeriodTime = Date.UTC(1970, 0, 1, 5);
  const yahooPeriod1s: string[] = [];
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input).includes('127.0.0.1')) return originalFetch(input, init);
    const url = new URL(String(input));
    yahooPeriod1s.push(`${url.searchParams.get('interval')} ${url.searchParams.get('period1')}`);
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: { symbol: 'IBM', firstTradeDate: -252_322_200 },
              timestamp: [firstDailyTime / 1000],
              indicators: {
                quote: [{ open: [18.3], high: [18.5], low: [18.2], close: [18.4], volume: [400] }],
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
    query: async (text: string) => {
      if (text.includes('from public.market_candles')) return { rowCount: 0, rows: [] };
      if (text.includes('from public.market_fetch_windows')) return { rowCount: 0, rows: [] };
      if (text.includes('insert into public.market_fetch_windows')) return { rowCount: 1, rows: [] };
      throw new Error(`Unexpected query in 1970 inception test: ${text}`);
    },
  } as unknown as Db;

  const logged: string[] = [];
  console.log = (...args: unknown[]) => void logged.push(args.map(String).join(' '));
  const server = createServer(db, {});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const candles = (interval: string, query: string) =>
      originalFetch(
        `http://127.0.0.1:${address.port}/candles?venue=stocks&symbol=IBM&interval=${interval}&limit=1000&${query}`,
      );

    for (const [interval, endTime] of [
      ['1d', firstDailyTime - 1],
      ['1w', firstPeriodTime - 1],
      ['1M', firstPeriodTime - 1],
    ] as const) {
      const response = await candles(interval, `endTime=${endTime}`);
      assert.equal(response.status, 200, `${interval} endTime=${endTime}`);
      assert.deepEqual(await response.json(), [], 'nothing is stored before 1970');
    }
    // The provider is still never asked for a time before the epoch.
    assert.deepEqual(yahooPeriod1s, ['1d 0', '1wk 345600', '1mo 0']);

    for (const invalid of ['0', '-1', 'abc', '1.5', '', '9007199254740992']) {
      const response = await candles('1d', `endTime=${encodeURIComponent(invalid)}`);
      assert.equal(response.status, 400, `endTime=${invalid}`);
      assert.deepEqual(await response.json(), { error: 'Invalid endTime.' });
    }
    const startRejected = await candles('1d', 'startTime=0&endTime=138599999');
    assert.equal(startRejected.status, 400);
    assert.deepEqual(await startRejected.json(), { error: 'Invalid startTime.' });

    // These rejections answer without awaiting anything; each one must still reach the log.
    assert.equal(logged.filter((line) => line.includes('/candles?') && line.endsWith(')')).length, 10);
    assert.ok(logged.some((line) => line.includes('endTime=abc') && line.includes('→ 400')));
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    console.log = originalLog;
    globalThis.fetch = originalFetch;
    for (const [key, value] of originalAlpacaValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('an unverified live tail keeps the legacy refresh token and reports the true state beside it', async () => {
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
  const candleTime = Date.UTC(2026, 5, 2, 13, 30);
  const cached = [
    { time: candleTime, open: 19.09, high: 19.155, low: 19.08, close: 19.09, volume: 958_240 },
  ];

  Date.now = () => now;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    // The test's own request to the local server must still reach it.
    if (String(input).includes('127.0.0.1')) return originalFetch(input, init);
    // Yahoo's "no rows here" shape for a symbol that no longer trades.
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
      if (text.includes('from public.market_fetch_windows')) return { rowCount: 0, rows: [] };
      if (text.includes('update public.market_fetch_windows') && text.includes('set bars = $9')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('insert into public.market_fetch_windows')) {
        return { rowCount: 1, rows: text.includes('claim_token') ? [{ '?column?': 1 }] : [] };
      }
      throw new Error(`Unexpected query in unverified-tail header test: ${text}`);
    },
  } as unknown as Db;

  const server = createServer(db, {});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(
      `http://127.0.0.1:${address.port}/candles?venue=stocks&symbol=FONR&interval=1d&limit=1&refreshTail=true`,
    );

    assert.equal(response.status, 200);
    // The app is a separately deployed image that coerces any token it does not recognise to
    // `degraded`. Emitting the raw state here would brand a delisted symbol's complete series
    // stale for as long as the two images disagree, so the legacy vocabulary is preserved...
    assert.equal(response.headers.get('x-market-data-refresh'), 'fresh');
    // ...and the state that actually happened travels beside it.
    assert.equal(response.headers.get('x-market-data-tail-state'), 'fresh-unverified');
    assert.deepEqual(await response.json(), [
      [candleTime, 19.09, 19.155, 19.08, 19.09, 958_240],
    ]);

    // Every other state passes through unchanged on BOTH headers, so the collapse cannot
    // quietly grow into a blanket rewrite.
    const passthrough = await fetch(
      `http://127.0.0.1:${address.port}/candles?venue=stocks&symbol=FONR&interval=1d&limit=1`,
    );
    assert.equal(passthrough.status, 200);
    assert.equal(passthrough.headers.get('x-market-data-refresh'), 'not-requested');
    assert.equal(passthrough.headers.get('x-market-data-tail-state'), 'not-requested');
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    for (const [key, value] of originalAlpacaValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});


test('a deferred live tail also keeps the legacy token, and is not reported as unverified', async () => {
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
  const candleTime = Date.UTC(2026, 5, 2, 13, 30);
  const cached = [
    { time: candleTime, open: 19.09, high: 19.155, low: 19.08, close: 19.09, volume: 958_240 },
  ];

  Date.now = () => now;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    // The test's own request to the local server must still reach it.
    if (String(input).includes('127.0.0.1')) return originalFetch(input, init);
    // Yahoo's "no rows here" shape for a symbol that no longer trades.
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
      if (text.includes('from public.market_fetch_windows') && text.includes('bars > 0')) {
        // The claim holder completed this bucket with bars moments ago: the deferral is
        // vouched for. Without a receipt it would be reported unverified, which is the other
        // half of that contract and is pinned in gapfill.test.mts.
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('from public.market_fetch_windows')) return { rowCount: 0, rows: [] };
      if (text.includes('update public.market_fetch_windows') && text.includes('set bars = $9')) {
        return { rowCount: 1, rows: [{ '?column?': 1 }] };
      }
      if (text.includes('insert into public.market_fetch_windows')) {
        // No claim row comes back, so this request loses the tail-refresh claim.
        return { rowCount: 0, rows: [] };
      }
      throw new Error(`Unexpected query in deferred-tail header test: ${text}`);
    },
  } as unknown as Db;

  const server = createServer(db, {});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(
      `http://127.0.0.1:${address.port}/candles?venue=stocks&symbol=FONR&interval=1d&limit=1&refreshTail=true`,
    );

    assert.equal(response.status, 200);
    // The app is a separately deployed image that coerces any token it does not recognise to
    // `degraded`. Emitting the raw state here would brand a delisted symbol's complete series
    // stale for as long as the two images disagree, so the legacy vocabulary is preserved...
    assert.equal(response.headers.get('x-market-data-refresh'), 'fresh');
    // ...and the state that actually happened travels beside it.
    // The distinction the split exists for: contention is not darkness, and only the
    // latter is evidence about the tail.
    assert.equal(response.headers.get('x-market-data-tail-state'), 'deferred');
    assert.deepEqual(await response.json(), [
      [candleTime, 19.09, 19.155, 19.08, 19.09, 958_240],
    ]);

    // Every other state passes through unchanged on BOTH headers, so the collapse cannot
    // quietly grow into a blanket rewrite.
    const passthrough = await fetch(
      `http://127.0.0.1:${address.port}/candles?venue=stocks&symbol=FONR&interval=1d&limit=1`,
    );
    assert.equal(passthrough.status, 200);
    assert.equal(passthrough.headers.get('x-market-data-refresh'), 'not-requested');
    assert.equal(passthrough.headers.get('x-market-data-tail-state'), 'not-requested');
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    for (const [key, value] of originalAlpacaValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

/**
 * Gives a fake pool the clients a live breadth read takes. Transaction control and `set local`
 * are recorded in `statements`; every other statement runs through the pool's own `query`.
 */
const withBreadthClients = (db: Db, statements: string[] = []): Db =>
  ({
    query: (text: string, values?: unknown[]) => db.query(text, values),
    connect: async () => ({
      query: async (text: string, values?: unknown[]) => {
        statements.push(text);
        return /^(begin|commit|rollback|set local )/.test(text)
          ? { rowCount: 0, rows: [] }
          : db.query(text, values);
      },
      on: () => {},
      off: () => {},
      release: () => {},
    }),
  }) as unknown as Db;

/** The first line of each recorded statement: enough to tell the kernel from the rest. */
const statementHeads = (statements: readonly string[]): string[] =>
  statements.map((statement) => statement.split('\n')[0]!.trim());

test('breadth answers percent candles, validates before database access and maps failures', async () => {
  const queries: unknown[][] = [];
  const statements: string[] = [];
  let failing = false;
  const pool = {
    query: async (_sql: string, values: unknown[]) => {
      queries.push(values);
      if (failing) throw new Error('database down');
      return {
        rowCount: 1,
        rows: [
          {
            time: '1767623400000',
            counted_50: 4,
            above_open_50: 1,
            above_high_50: 4,
            above_low_50: 0,
            above_close_50: 3,
          },
        ],
      };
    },
  } as unknown as Db;
  const db = withBreadthClients(pool, statements);
  const server = createServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const post = (body: unknown) =>
      fetch(`http://127.0.0.1:${address.port}/breadth`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const body = {
      symbols: ['aapl', 'msft', 'nvda', 'brk-b'],
      period: 50,
      interval: '1d',
      limit: 300,
      endTime: 1_790_000_000_000,
    };

    const response = await post(body);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), {
      candles: [[1_767_623_400_000, 25, 100, 0, 75, 0]],
      requested: 4,
      counted: 4,
    });
    assert.deepEqual(queries[0], [['AAPL', 'MSFT', 'NVDA', 'BRK-B'], 1_790_000_000_000, 369]);
    // The timeout is local to the read's own transaction, so no other pool user inherits it.
    assert.deepEqual(statementHeads(statements), [
      'begin',
      'set local statement_timeout = 20000',
      'with candle_rows as (',
      'commit',
    ]);

    for (const invalid of [
      { ...body, period: 30 },
      { ...body, interval: '1h' },
      { ...body, symbols: [] },
    ]) {
      const rejected = await post(invalid);
      assert.equal(rejected.status, 400);
    }
    assert.equal(queries.length, 1);

    failing = true;
    const failed = await post(body);
    assert.equal(failed.status, 502);
    assert.deepEqual(await failed.json(), { error: 'Failed to read market breadth.' });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

const startBreadthServer = async (
  db: Db,
): Promise<{
  post: (query: string, body: unknown) => Promise<Response>;
  close: () => Promise<void>;
}> => {
  const server = createServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    post: (query, body) =>
      fetch(`http://127.0.0.1:${address.port}/breadth${query}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
};

const breadthBody = (overrides: Record<string, unknown> = {}) => ({
  period: 50,
  interval: '1d',
  limit: 300,
  endTime: 1_790_000_000_000,
  ...overrides,
});

const liveBreadthRow = {
  time: '1767623400000',
  counted_50: 4,
  above_open_50: 1,
  above_high_50: 4,
  above_low_50: 0,
  above_close_50: 3,
};

test('a built universe answers from storage past the live limiter', async () => {
  const builtList = ['AAPL', 'MSFT', 'NVDA', 'BRK-B'];
  const storedHash = toBreadthMembership(builtList).hash;
  const memberships: unknown[][] = [];
  const storedReads: unknown[][] = [];
  let liveStarted = 0;
  let liveReady: () => void = () => {};
  const bothLiveStarted = new Promise<void>((resolve) => {
    liveReady = resolve;
  });
  let releaseLive: () => void = () => {};
  const liveGate = new Promise<void>((resolve) => {
    releaseLive = resolve;
  });
  const db = withBreadthClients({
    query: async (text: string, values: unknown[]) => {
      if (text.includes('from public.market_breadth_universes as universe')) {
        storedReads.push(values);
        return {
          rowCount: 2,
          rows: [1_767_623_400_000, 1_767_709_800_000].map((time, index) => ({
            member_count: 4,
            built: true,
            symbols_hash: storedHash,
            pending_hash: null,
            time,
            counted: 4,
            above_open: index,
            above_high: 4,
            above_low: 0,
            above_close: 2 + index,
          })),
        };
      }
      if (text.includes('insert into public.market_breadth_universes')) {
        memberships.push(values);
        return { rowCount: 1, rows: [] };
      }
      if (text.includes('from candle_rows')) {
        liveStarted += 1;
        if (liveStarted === 2) liveReady();
        await liveGate;
        return { rowCount: 1, rows: [liveBreadthRow] };
      }
      throw new Error(`Unexpected query: ${text}`);
    },
  } as unknown as Db);
  const { post, close } = await startBreadthServer(db);

  try {
    const live = [1, 2].map((limit) =>
      post('', breadthBody({ symbols: builtList, limit, endTime: 1_790_000_000_000 + limit })),
    );
    await bothLiveStarted;
    const busy = await post('', breadthBody({ symbols: builtList, limit: 3 }));
    assert.equal(busy.status, 429);

    const stored = await post('?universe=sp500', breadthBody());
    assert.equal(stored.status, 200);
    assert.equal(stored.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await stored.json(), {
      candles: [
        [1_767_623_400_000, 0, 100, 0, 50, 0],
        [1_767_709_800_000, 25, 100, 0, 75, 0],
      ],
      requested: 4,
      counted: 4,
    });
    assert.deepEqual(storedReads[0], ['sp500', 50, 1_790_000_000_000, 320, 0.5]);

    // The same list in another order and case is not a change.
    const same = await post(
      '?universe=sp500',
      breadthBody({ symbols: ['brk-b', 'nvda', 'msft', 'aapl'] }),
    );
    assert.equal(same.status, 200);
    assert.equal(memberships.length, 0);

    // A new list is registered, and the built list keeps answering until a rebuild adopts it.
    const changed = await post(
      '?universe=sp500',
      breadthBody({ symbols: ['AAPL', 'MSFT', 'NVDA', 'BRK-B', 'AVGO'] }),
    );
    assert.equal(changed.status, 200);
    assert.equal(((await changed.json()) as { requested: number }).requested, 4);
    assert.equal(memberships.length, 1);
    assert.deepEqual(memberships[0]!.slice(0, 2), [
      'sp500',
      ['AAPL', 'AVGO', 'BRK-B', 'MSFT', 'NVDA'],
    ]);

    releaseLive();
    for (const response of await Promise.all(live)) assert.equal(response.status, 200);
  } finally {
    releaseLive();
    await close();
  }
});

test('an unbuilt universe reads live up to 200,000 rows and waits beyond', async () => {
  let stored: 'absent' | 'unbuilt' = 'absent';
  const memberships: unknown[][] = [];
  const liveReads: unknown[][] = [];
  const db = withBreadthClients({
    query: async (text: string, values: unknown[]) => {
      if (text.includes('from public.market_breadth_universes as universe')) {
        if (stored === 'absent') return { rowCount: 0, rows: [] };
        return {
          rowCount: 1,
          rows: [
            {
              member_count: 3,
              built: false,
              symbols_hash: 'unbuilt-hash',
              pending_hash: null,
              time: null,
              counted: null,
              above_open: null,
              above_high: null,
              above_low: null,
              above_close: null,
            },
          ],
        };
      }
      if (text.includes('insert into public.market_breadth_universes')) {
        memberships.push(values);
        return { rowCount: 1, rows: [] };
      }
      if (text.includes('from candle_rows')) {
        liveReads.push(values);
        return { rowCount: 1, rows: [liveBreadthRow] };
      }
      throw new Error(`Unexpected query: ${text}`);
    },
  } as unknown as Db);
  const { post, close } = await startBreadthServer(db);

  try {
    const small = await post(
      '?universe=russell2000',
      breadthBody({ symbols: ['A', 'B', 'C', 'D'] }),
    );
    assert.equal(small.status, 200);
    assert.deepEqual(await small.json(), {
      candles: [[1_767_623_400_000, 25, 100, 0, 75, 0]],
      requested: 4,
      counted: 4,
    });
    assert.equal(liveReads.length, 1);
    assert.equal(memberships.length, 1, 'the list is registered for the first build');

    const preparing = async (
      query: string,
      symbols: string[],
      overrides: Record<string, unknown> = {},
    ) => {
      const response = await post(query, breadthBody({ symbols, ...overrides }));
      assert.equal(response.status, 503, query);
      assert.equal(response.headers.get('retry-after'), '60');
      assert.deepEqual(await response.json(), {
        error: 'Market breadth for this universe is being prepared.',
      });
    };
    const names = (count: number) => Array.from({ length: count }, (_, index) => `R${index}`);
    // The S&P 500's daily read is 503 x 369 rows; its weekly read (1,574 rows a name) and the
    // Russell 1000's daily read (1,015 names) are too long to finish before the timeout.
    const sp500 = await post('?universe=sp500', breadthBody({ symbols: names(503) }));
    assert.equal(sp500.status, 200);
    assert.equal(liveReads.length, 2);
    await preparing('?universe=sp500', names(503), { interval: '1w' });
    await preparing('?universe=russell1000', names(1_015));
    // The history rule is not part of the live read, so us-stocks never falls through to it.
    await preparing('?universe=us-stocks', ['A', 'B']);
    assert.equal(liveReads.length, 2);
    assert.equal(memberships.length, 5);

    for (const state of ['absent', 'unbuilt'] as const) {
      stored = state;
      const unavailable = await post('?universe=sp500', breadthBody());
      assert.equal(unavailable.status, 503, state);
      assert.deepEqual(await unavailable.json(), {
        error: 'Market breadth constituents are unavailable.',
      });
    }
    assert.equal(liveReads.length, 2);
  } finally {
    await close();
  }
});

test('a live breadth read sets its timeout in its own transaction and rolls back when cancelled', async () => {
  const statements: string[] = [];
  let cancelling = true;
  const db = withBreadthClients(
    {
      query: async (text: string) => {
        if (!text.includes('from candle_rows')) throw new Error(`Unexpected query: ${text}`);
        if (cancelling) {
          throw Object.assign(new Error('canceling statement due to statement timeout'), {
            code: '57014',
          });
        }
        return { rowCount: 1, rows: [liveBreadthRow] };
      },
    } as unknown as Db,
    statements,
  );
  const { post, close } = await startBreadthServer(db);

  try {
    const symbols = ['AAPL', 'MSFT', 'NVDA', 'BRK-B'];
    // More cancelled reads than there are slots: each gives its slot back.
    for (const limit of [1, 2, 3]) {
      const cancelled = await post('', breadthBody({ symbols, limit }));
      assert.equal(cancelled.status, 502);
      assert.deepEqual(await cancelled.json(), { error: 'Failed to read market breadth.' });
    }
    assert.deepEqual(statementHeads(statements).slice(0, 4), [
      'begin',
      'set local statement_timeout = 20000',
      'with candle_rows as (',
      'rollback',
    ]);

    cancelling = false;
    const next = await post('', breadthBody({ symbols }));
    assert.equal(next.status, 200);
  } finally {
    await close();
  }
});

test('breadth rejects an unknown universe and caps the body by universe', async () => {
  let queries = 0;
  const db = {
    query: async () => {
      queries += 1;
      return { rowCount: 0, rows: [] };
    },
  } as unknown as Db;
  const { post, close } = await startBreadthServer(db);

  try {
    for (const query of ['?universe=sp1500', '?universe=', '?universe=SP500']) {
      const unknown = await post(query, breadthBody({ symbols: ['AAPL'] }));
      assert.equal(unknown.status, 400, query);
    }
    assert.equal(queries, 0);

    // About 112 KB: over the live read's 64 KB, inside a universe request's 128 KB.
    const allStocks = Array.from(
      { length: 8_000 },
      (_, index) => `SYMBOL${String(index).padStart(4, '0')}`,
    );
    const tooLargeForLive = await post('', breadthBody({ symbols: allStocks }));
    assert.equal(tooLargeForLive.status, 413);
    assert.deepEqual(await tooLargeForLive.json(), {
      error: 'Breadth requests are limited to 65,536 bytes.',
    });
    const universeList = await post('?universe=us-stocks', breadthBody({ symbols: allStocks }));
    assert.equal(universeList.status, 503, 'parsed, registered, and waiting for its first build');

    const tooLarge = await post(
      '?universe=us-stocks',
      breadthBody({ symbols: allStocks.map((symbol) => symbol.padEnd(30, 'X')) }),
    );
    assert.equal(tooLarge.status, 413);
    assert.deepEqual(await tooLarge.json(), {
      error: 'Breadth requests are limited to 131,072 bytes.',
    });
  } finally {
    await close();
  }
});

test('breadth status reports each universe, the untaken marks and the lease', async () => {
  let failing = false;
  const db = {
    query: async (text: string) => {
      if (failing) throw new Error('database down');
      if (text.includes('history_rebuild_pending')) {
        return {
          rowCount: 2,
          rows: [
            {
              universe: 'djia',
              member_count: 30,
              pending_count: null,
              pending_since: null,
              algorithm: 'exact-sum-v1:min0',
              rebuilt_at: new Date('2026-09-20T02:00:00.000Z'),
              tail_written_at: new Date('2026-09-25T21:05:00.000Z'),
              // int8 columns arrive as strings unless db.ts's parser is installed.
              changed_from: '1790000000000',
              claimed_from: null,
              history_rebuild_pending: true,
              newest_time: '1789000000000',
              newest_counted: 30,
            },
            {
              universe: 'us-stocks',
              member_count: 4_100,
              pending_count: 4_120,
              pending_since: new Date('2026-09-25T20:00:00.000Z'),
              algorithm: null,
              rebuilt_at: null,
              tail_written_at: null,
              changed_from: null,
              claimed_from: null,
              history_rebuild_pending: false,
              newest_time: null,
              newest_counted: null,
            },
          ],
        };
      }
      if (text.includes('untaken_marks')) {
        return {
          rowCount: 1,
          rows: [
            {
              untaken_marks: 12,
              owner: 'worker-1:7:lease',
              locked_until: new Date('2026-09-25T21:08:00.000Z'),
            },
          ],
        };
      }
      throw new Error(`Unexpected query: ${text}`);
    },
  } as unknown as Db;
  const server = createServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}/breadth/status`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), {
      universes: [
        {
          universe: 'djia',
          memberCount: 30,
          pendingCount: null,
          pendingSince: null,
          algorithm: 'exact-sum-v1:min0',
          rebuiltAt: '2026-09-20T02:00:00.000Z',
          tailWrittenAt: '2026-09-25T21:05:00.000Z',
          changedFrom: 1_790_000_000_000,
          claimedFrom: null,
          historyRebuildPending: true,
          newestSession: { time: 1_789_000_000_000, counted: 30 },
        },
        {
          universe: 'us-stocks',
          memberCount: 4_100,
          pendingCount: 4_120,
          pendingSince: '2026-09-25T20:00:00.000Z',
          algorithm: null,
          rebuiltAt: null,
          tailWrittenAt: null,
          changedFrom: null,
          claimedFrom: null,
          historyRebuildPending: false,
          newestSession: null,
        },
      ],
      untakenMarks: 12,
      lease: { owner: 'worker-1:7:lease', lockedUntil: '2026-09-25T21:08:00.000Z' },
    });

    failing = true;
    const failed = await fetch(`http://127.0.0.1:${address.port}/breadth/status`);
    assert.equal(failed.status, 502);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
