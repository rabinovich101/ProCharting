import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import type { StrategyMetrics } from '../../../packages/proscript/src/index.ts';
import {
  BACKTEST_ENGINE_VERSION,
  BACKTEST_FULL_MIN_COVERAGE,
  BacktestCapacityError,
  BacktestConflictError,
  BacktestNotFoundError,
  BacktestStorageError,
  BacktestValidationError,
  BacktestWorker,
  claimBacktestRun,
  createBacktestApi,
  createBacktestRun,
  deleteExpiredBacktestRuns,
  getBacktestResults,
  normalizeStrategyMetrics,
  parseCreateBacktestInput,
  recordBacktestResult,
  selectCompletedBacktestCandles,
  summarizeBacktestResults,
  type BacktestResultWrite,
  type BacktestRunResource,
  type ClaimedBacktestRun,
} from '../src/backtests.ts';
import type { Db } from '../src/db.ts';
import { parseBacktestUniverse } from '../src/universe.ts';

const metrics = (overrides: Partial<StrategyMetrics> = {}): StrategyMetrics => ({
  initialCapital: 10_000,
  finalEquity: 11_000,
  netProfit: 1_000,
  netProfitPercent: 10,
  maxDrawdown: 500,
  maxDrawdownPercent: 5,
  totalCommission: 10,
  totalTrades: 4,
  winningTrades: 3,
  losingTrades: 1,
  winRatePercent: 75,
  grossProfit: 1_500,
  grossLoss: 500,
  profitFactor: 3,
  buyAndHoldReturn: 800,
  buyAndHoldReturnPercent: 8,
  exposurePercent: 50,
  ...overrides,
});

const resource = (overrides: Partial<BacktestRunResource> = {}): BacktestRunResource => ({
  id: '11111111-1111-4111-8111-111111111111',
  scope: 'selected',
  status: 'running',
  strategyHash: 'a'.repeat(64),
  engineVersion: BACKTEST_ENGINE_VERSION,
  timeframe: '1d',
  requestedBars: 3,
  asOf: Date.UTC(2026, 0, 10),
  universeVersion: 'test-version',
  progress: { total: 2, completed: 1, succeeded: 1, failed: 0 },
  summary: null,
  cancellationRequested: false,
  error: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  startedAt: '2026-01-01T00:00:01.000Z',
  completedAt: null,
  ...overrides,
});

const claimed = (overrides: Partial<ClaimedBacktestRun> = {}): ClaimedBacktestRun => ({
  ...resource(),
  strategySource: 'strategy "test"\nenter long when close > 0',
  ...overrides,
});

const storedRunRow = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: '11111111-1111-4111-8111-111111111111',
  scope: 'selected',
  status: 'queued',
  strategy_source: 'strategy "test"\nenter long when close > 0',
  strategy_hash: createHash('sha256')
    .update('strategy "test"\nenter long when close > 0')
    .digest('hex'),
  engine_version: BACKTEST_ENGINE_VERSION,
  timeframe: '1d',
  requested_bars: 100,
  as_of: 123_456,
  universe_version: 'test-version',
  target_count: 1,
  completed_count: 0,
  succeeded_count: 0,
  failed_count: 0,
  summary: null,
  error: null,
  cancel_requested_at: null,
  lease_owner: null,
  lease_expires_at: null,
  created_at: new Date('2026-01-01T00:00:00.000Z'),
  started_at: null,
  completed_at: null,
  targets: ['AAPL'],
  ...overrides,
});

test('create validation freezes selected targets and restricts full runs to daily/current universe', () => {
  const universe = parseBacktestUniverse(
    '# US-listed symbols (Yahoo-normalized), 2 total\nAAPL\nMSFT\n',
  );
  const selected = parseCreateBacktestInput(
    {
      scope: 'selected',
      symbols: ['aapl', 'AAPL', 'msft'],
      strategySource: 'strategy "test"',
      timeframe: '1h',
      requestedBars: 100,
    },
    universe,
    123_456,
  );
  assert.deepEqual(selected.targets, ['AAPL', 'MSFT']);
  assert.equal(selected.input.asOf, 123_456);

  assert.throws(
    () =>
      parseCreateBacktestInput(
        {
          scope: 'full',
          universeVersion: universe.version,
          strategySource: 'strategy "test"',
          timeframe: '1h',
          requestedBars: 100,
        },
        universe,
      ),
    (error) => error instanceof BacktestValidationError && /1d timeframe only/.test(error.message),
  );
  assert.throws(
    () =>
      parseCreateBacktestInput(
        {
          scope: 'full',
          universeVersion: 'stale',
          strategySource: 'strategy "test"',
          timeframe: '1d',
          requestedBars: 100,
        },
        universe,
      ),
    (error) => error instanceof BacktestConflictError && /refresh and retry/.test(error.message),
  );
  assert.throws(
    () =>
      parseCreateBacktestInput(
        {
          scope: 'selected',
          symbols: ['AAPL'],
          strategySource: 'strategy "test"',
          timeframe: '1d',
          requestedBars: 100,
          asOf: 123_457,
        },
        universe,
        123_456,
      ),
    (error) => error instanceof BacktestValidationError && /future/.test(error.message),
  );
});

test('invalid ProScript is rejected before a durable run is inserted', async () => {
  let queryCalls = 0;
  const db = {
    query: async () => {
      queryCalls += 1;
      return { rowCount: 0, rows: [] };
    },
  } as unknown as Db;

  await assert.rejects(
    createBacktestRun(
      db,
      {
        scope: 'full',
        universeVersion: 'test-version',
        strategySource: 'strategy "Broken"\nthis is not ProScript',
        timeframe: '1d',
        requestedBars: 100,
        asOf: 123_456,
      },
      ['AAPL'],
    ),
    (error) =>
      error instanceof BacktestValidationError && /Invalid strategySource/.test(error.message),
  );
  assert.equal(queryCalls, 0);
});

test('profit-factor serialization distinguishes finite, infinite, and undefined values', () => {
  assert.deepEqual(
    {
      value: normalizeStrategyMetrics(metrics({ profitFactor: Number.POSITIVE_INFINITY }))
        .profitFactor,
      state: normalizeStrategyMetrics(metrics({ profitFactor: Number.POSITIVE_INFINITY }))
        .profitFactorState,
    },
    { value: null, state: 'infinite' },
  );
  assert.equal(
    normalizeStrategyMetrics(metrics({ profitFactor: null })).profitFactorState,
    'undefined',
  );
  assert.equal(normalizeStrategyMetrics(metrics({ profitFactor: 3 })).profitFactorState, 'finite');

  const finite = normalizeStrategyMetrics(metrics({ netProfitPercent: -5, netProfit: -500 }));
  const infinite = normalizeStrategyMetrics(
    metrics({ grossLoss: 0, grossProfit: 500, profitFactor: Number.POSITIVE_INFINITY }),
  );
  const summary = summarizeBacktestResults(3, [
    { status: 'success', metrics: infinite },
    { status: 'error', metrics: null },
    { status: 'success', metrics: finite },
  ]);
  assert.equal(summary.succeeded, 2);
  assert.equal(summary.failed, 1);
  assert.equal(summary.medianReturnPercent, 2.5);
  assert.equal(summary.profitFactorState, 'finite');
  assert.equal(summary.profitFactor, 4);
});

test('worker compiles once, resumes only missing targets, and writes compact cache results', async () => {
  let compileCalls = 0;
  let runCalls = 0;
  let claimCalls = 0;
  const writes: BacktestResultWrite[] = [];
  let finalized: { cancelled: boolean } | null = null;
  const run = claimed();
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const worker = new BacktestWorker(db, {
    workerId: 'worker-test',
    dependencies: {
      finalizeExpiredCancellations: async () => {},
      claim: async () => (claimCalls++ === 0 ? run : null),
      pendingTargets: async () => [{ ordinal: 1, symbol: 'MSFT' }],
      renew: async () => ({ cancellationRequested: false }),
      loadCandles: async () => [
        { time: Date.UTC(2026, 0, 5), open: 10, high: 11, low: 9, close: 10, volume: 100 },
        { time: Date.UTC(2026, 0, 6), open: 10, high: 12, low: 10, close: 11, volume: 100 },
        { time: Date.UTC(2026, 0, 7), open: 11, high: 13, low: 11, close: 12, volume: 100 },
      ],
      record: async (_id, _worker, _lease, write) => {
        writes.push(write);
        return true;
      },
      finalize: async (_run, _worker, cancelled) => {
        finalized = { cancelled };
      },
      fail: async () => assert.fail('valid source must not fail the run'),
      compile: () => {
        compileCalls += 1;
        return {} as never;
      },
      run: () => {
        runCalls += 1;
        return metrics({ profitFactor: Number.POSITIVE_INFINITY });
      },
    },
  });

  assert.equal(await worker.runOnce(), true);
  assert.equal(compileCalls, 1);
  assert.equal(runCalls, 1, 'already-persisted AAPL is absent from pending targets');
  assert.equal(writes.length, 1);
  assert.equal(writes[0]!.symbol, 'MSFT');
  assert.equal(writes[0]!.metrics?.profitFactor, null);
  assert.equal(writes[0]!.metrics?.profitFactorState, 'infinite');
  assert.deepEqual(finalized, { cancelled: false });
});

test('worker honors persisted cancellation before loading the next symbol', async () => {
  let loaded = 0;
  let finalized = false;
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const worker = new BacktestWorker(db, {
    workerId: 'worker-cancel',
    dependencies: {
      finalizeExpiredCancellations: async () => {},
      claim: async () => claimed(),
      pendingTargets: async () => [{ ordinal: 0, symbol: 'AAPL' }],
      renew: async () => ({ cancellationRequested: true }),
      loadCandles: async () => {
        loaded += 1;
        return [];
      },
      record: async () => true,
      finalize: async (_run, _worker, cancelled) => {
        finalized = cancelled;
      },
      fail: async () => {},
      compile: () => ({}) as never,
      run: () => metrics(),
    },
  });

  await worker.runOnce();
  assert.equal(loaded, 0);
  assert.equal(finalized, true);
});

test('worker leaves retryable cache-storage outages for lease recovery', async () => {
  let recorded = false;
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const worker = new BacktestWorker(db, {
    workerId: 'worker-storage',
    dependencies: {
      finalizeExpiredCancellations: async () => {},
      claim: async () => claimed(),
      pendingTargets: async () => [{ ordinal: 0, symbol: 'AAPL' }],
      renew: async () => ({ cancellationRequested: false }),
      loadCandles: async () => {
        throw new BacktestStorageError('database unavailable');
      },
      record: async () => {
        recorded = true;
        return true;
      },
      finalize: async () => assert.fail('outage must not terminalize the run'),
      fail: async () => assert.fail('outage must not permanently fail the run'),
      compile: () => ({}) as never,
      run: () => metrics(),
    },
  });

  await assert.rejects(worker.runOnce(), BacktestStorageError);
  assert.equal(recorded, false);
});

test('full-universe rows below the coverage threshold are excluded as errors', async () => {
  const writes: BacktestResultWrite[] = [];
  const start = Date.UTC(2026, 0, 1);
  const candles = Array.from({ length: 8 }, (_, index) => ({
    time: start + index * 24 * 60 * 60 * 1_000,
    open: 10,
    high: 11,
    low: 9,
    close: 10,
    volume: 100,
  }));
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const worker = new BacktestWorker(db, {
    dependencies: {
      finalizeExpiredCancellations: async () => {},
      claim: async () =>
        claimed({
          scope: 'full',
          requestedBars: 10,
          asOf: Date.UTC(2026, 0, 20),
          progress: { total: 1, completed: 0, succeeded: 0, failed: 0 },
        }),
      pendingTargets: async () => [{ ordinal: 0, symbol: 'NEWIPO' }],
      renew: async () => ({ cancellationRequested: false }),
      loadCandles: async () => candles,
      record: async (_id, _worker, _lease, write) => {
        writes.push(write);
        return true;
      },
      finalize: async () => {},
      fail: async () => assert.fail('coverage is a symbol error, not a run failure'),
      compile: () => ({}) as never,
      run: () => assert.fail('insufficient coverage must not execute the strategy'),
    },
  });

  assert.equal(BACKTEST_FULL_MIN_COVERAGE, 0.9);
  await worker.runOnce();
  assert.equal(writes.length, 1);
  assert.equal(writes[0]!.status, 'error');
  assert.equal(writes[0]!.barsUsed, 8);
  assert.equal(writes[0]!.historyStart, candles[0]!.time);
  assert.equal(writes[0]!.historyEnd, candles.at(-1)!.time);
  assert.equal(writes[0]!.metrics, null);
  assert.match(writes[0]!.error ?? '', /9 required \(90% coverage\)/);
});

test('unfinished final candle is excluded at the frozen asOf', () => {
  const asOf = Date.UTC(2026, 0, 3, 12);
  const candles = [
    { time: Date.UTC(2026, 0, 1), open: 1, high: 1, low: 1, close: 1, volume: 1 },
    { time: Date.UTC(2026, 0, 2), open: 2, high: 2, low: 2, close: 2, volume: 1 },
    { time: Date.UTC(2026, 0, 3), open: 3, high: 3, low: 3, close: 3, volume: 1 },
  ];
  assert.deepEqual(
    selectCompletedBacktestCandles(candles, '1d', 3, asOf).map((candle) => candle.close),
    [1, 2],
  );
});

test('requestId retries resolve frozen runs before current-universe admission', async () => {
  const currentUniverse = parseBacktestUniverse(
    '# US-listed symbols (Yahoo-normalized), 2 total\nAAPL\nMSFT\n',
  );
  const existing = storedRunRow({
    scope: 'full',
    universe_version: 'us-previous-version',
    target_count: 1,
    targets: ['AAPL'],
  });
  const db = {
    query: async () => ({ rowCount: 1, rows: [existing] }),
  } as unknown as Db;
  const api = createBacktestApi(db, currentUniverse);
  const payload = {
    requestId: existing.id,
    scope: 'full',
    universeVersion: 'us-previous-version',
    strategySource: existing.strategy_source,
    timeframe: '1d',
    requestedBars: 100,
    asOf: 123_456,
  };

  const retry = await api.create(payload);
  assert.equal(retry.id, existing.id);
  assert.equal(retry.universeVersion, 'us-previous-version');

  await assert.rejects(
    api.create({ ...payload, strategySource: 'strategy "Different"\nenter long when close > 0' }),
    (error) => error instanceof BacktestConflictError && /different backtest/.test(error.message),
  );
});

test('unique-constraint races return the same idempotent run even with server-generated asOf', async () => {
  const universe = parseBacktestUniverse('# US-listed symbols (Yahoo-normalized), 1 total\nAAPL\n');
  const parsed = parseCreateBacktestInput(
    {
      requestId: '11111111-1111-4111-8111-111111111111',
      scope: 'full',
      universeVersion: universe.version,
      strategySource: 'strategy "test"\nenter long when close > 0',
      timeframe: '1d',
      requestedBars: 100,
    },
    universe,
    999_999,
  );

  for (const constraint of [
    'strategy_backtest_runs_pkey',
    'strategy_backtest_one_active_full_idx',
  ]) {
    let call = 0;
    const db = {
      query: async () => {
        call += 1;
        if (call === 1) throw { code: '23505', constraint };
        return {
          rowCount: 1,
          rows: [
            storedRunRow({
              scope: 'full',
              as_of: 123_456,
              universe_version: universe.version,
            }),
          ],
        };
      },
    } as unknown as Db;

    const retry = await createBacktestRun(db, parsed.input, parsed.targets);
    assert.equal(retry.id, parsed.input.requestId);
    assert.equal(retry.asOf, 123_456);
  }
});

test('selected-run admission is transactional and preserves retries at capacity', async () => {
  const source = 'strategy "test"\nenter long when close > 0';
  const input = {
    requestId: '11111111-1111-4111-8111-111111111111',
    scope: 'selected' as const,
    symbols: ['AAPL'],
    universeVersion: 'test-version',
    strategySource: source,
    timeframe: '1d' as const,
    requestedBars: 100,
    asOf: 123_456,
    asOfProvided: true,
  };
  const statements: string[] = [];
  let released = false;
  const retryClient = {
    query: async (text: string) => {
      statements.push(text);
      if (text.includes('array_agg')) {
        return { rowCount: 1, rows: [storedRunRow()] };
      }
      return { rowCount: 0, rows: [] };
    },
    release: () => {
      released = true;
    },
  };
  const retryDb = { connect: async () => retryClient } as unknown as Db;

  const retry = await createBacktestRun(retryDb, input, ['AAPL'], 1);
  assert.equal(retry.id, input.requestId);
  assert.ok(statements.some((text) => /pg_advisory_xact_lock/.test(text)));
  assert.ok(statements.some((text) => text === 'commit'));
  assert.ok(!statements.some((text) => /count\(\*\)/.test(text)));
  assert.equal(released, true);

  const capacityStatements: string[] = [];
  const capacityClient = {
    query: async (text: string) => {
      capacityStatements.push(text);
      if (/count\(\*\)/.test(text)) return { rowCount: 1, rows: [{ count: 1 }] };
      return { rowCount: 0, rows: [] };
    },
    release: () => {},
  };
  const capacityDb = { connect: async () => capacityClient } as unknown as Db;
  await assert.rejects(
    createBacktestRun(capacityDb, { ...input, requestId: undefined }, ['AAPL'], 1),
    BacktestCapacityError,
  );
  assert.ok(capacityStatements.some((text) => text === 'rollback'));
  assert.ok(!capacityStatements.some((text) => /insert into/.test(text)));
});

test('result filtering includes queued targets and unknown runs fail before page queries', async () => {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  const db = {
    query: async (text: string, values?: unknown[]) => {
      calls.push({ text, values });
      if (text.includes('select * from public.strategy_backtest_runs')) {
        return { rowCount: 1, rows: [storedRunRow()] };
      }
      if (text.includes('count(*)')) return { rowCount: 1, rows: [{ count: 1 }] };
      return {
        rowCount: 1,
        rows: [
          {
            ordinal: 0,
            symbol: 'MSFT',
            status: null,
            bars_used: null,
            history_start: null,
            history_end: null,
            metrics: null,
            error: null,
          },
        ],
      };
    },
  } as unknown as Db;

  const page = await getBacktestResults(
    db,
    '11111111-1111-4111-8111-111111111111',
    0,
    25,
    ' ms ',
    'queued',
  );
  assert.equal(page.query, 'MS');
  assert.equal(page.statusFilter, 'queued');
  assert.equal(page.results[0]!.status, 'queued');
  assert.deepEqual(calls[1]!.values, [page.runId, 'MS', 'queued']);
  assert.deepEqual(calls[2]!.values, [page.runId, 'MS', 'queued', 0, 25]);
  assert.match(calls[1]!.text, /result\.symbol is null/);

  let missingCalls = 0;
  const missingDb = {
    query: async () => {
      missingCalls += 1;
      return { rowCount: 0, rows: [] };
    },
  } as unknown as Db;
  await assert.rejects(
    getBacktestResults(missingDb, '22222222-2222-4222-8222-222222222222', 0, 25),
    BacktestNotFoundError,
  );
  assert.equal(missingCalls, 1);
});

test('terminal retention cleanup is bounded and worker cleanup is throttled', async () => {
  let cleanupSql = '';
  let cleanupValues: unknown[] | undefined;
  const db = {
    query: async (text: string, values?: unknown[]) => {
      cleanupSql = text;
      cleanupValues = values;
      return { rowCount: 3, rows: [{ id: 'one' }, { id: 'two' }, { id: 'three' }] };
    },
  } as unknown as Db;
  assert.equal(await deleteExpiredBacktestRuns(db, 5_000, 3), 3);
  assert.deepEqual(cleanupValues, [5_000, 3]);
  assert.match(cleanupSql, /status in \('completed', 'partial', 'cancelled', 'failed'\)/);
  assert.match(cleanupSql, /completed_at < now\(\)/);
  assert.match(cleanupSql, /for update skip locked/);
  assert.match(cleanupSql, /limit \$2/);

  let cleanupCalls = 0;
  const worker = new BacktestWorker(db, {
    cleanupIntervalMs: 60_000,
    dependencies: {
      cleanupExpiredRuns: async () => {
        cleanupCalls += 1;
        return 0;
      },
      finalizeExpiredCancellations: async () => {},
      claim: async () => null,
    },
  });
  assert.equal(await worker.runOnce(), false);
  assert.equal(await worker.runOnce(), false);
  assert.equal(cleanupCalls, 1);
});

test('run creation is atomic and lease/result SQL is fenced and idempotent', async () => {
  const calls: Array<{ text: string; values: unknown[] | undefined }> = [];
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const db = {
    query: async (text: string, values?: unknown[]) => {
      calls.push({ text, values });
      if (text.includes('select * from inserted_run')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: values![0],
              scope: values![1],
              status: 'queued',
              strategy_source: values![2],
              strategy_hash: values![3],
              engine_version: values![4],
              timeframe: '1d',
              requested_bars: 100,
              as_of: 123_456,
              universe_version: 'v1',
              target_count: 2,
              completed_count: 0,
              succeeded_count: 0,
              failed_count: 0,
              summary: null,
              error: null,
              cancel_requested_at: null,
              lease_owner: null,
              lease_expires_at: null,
              created_at: createdAt,
              started_at: null,
              completed_at: null,
            },
          ],
        };
      }
      return { rowCount: text.includes('returning id') ? 1 : 0, rows: [] };
    },
  } as unknown as Db;

  await createBacktestRun(
    db,
    {
      scope: 'full',
      universeVersion: 'v1',
      strategySource: 'strategy "test"\nenter long when close > 0',
      timeframe: '1d',
      requestedBars: 100,
      asOf: 123_456,
    },
    ['AAPL', 'MSFT'],
  );
  assert.match(calls[0]!.text, /with inserted_run as/);
  assert.match(calls[0]!.text, /insert into public\.strategy_backtest_targets/);
  assert.equal(calls[0]!.values?.[4], BACKTEST_ENGINE_VERSION);

  await claimBacktestRun(db, 'worker', 60_000);
  assert.match(calls[1]!.text, /for update skip locked/);
  assert.match(calls[1]!.text, /lease_expires_at/);

  await recordBacktestResult(db, resource().id, 'worker', 60_000, {
    symbol: 'AAPL',
    status: 'error',
    barsUsed: 0,
    historyStart: null,
    historyEnd: null,
    metrics: null,
    error: 'missing cache',
  });
  assert.match(calls[2]!.text, /on conflict \(run_id, symbol\) do nothing/);
  assert.match(calls[2]!.text, /lease_owner = \$2/);
  assert.match(calls[2]!.text, /completed_count = completed_count \+/);
});
