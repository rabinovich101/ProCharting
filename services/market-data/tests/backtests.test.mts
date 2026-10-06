import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import {
  STRATEGY_METRICS_SCHEMA_VERSION,
  compileProScript,
  runCompiledProScript,
  type StrategyMetrics,
  type StrategySideStatistics,
  type StrategyTrade,
  type StrategyTradeStatistics,
} from '../../../packages/proscript/src/index.ts';
import {
  BACKTEST_ENGINE_VERSION,
  BACKTEST_FULL_MIN_COVERAGE,
  BACKTEST_MAX_BARS,
  BACKTEST_TRADE_SORTS,
  BacktestCapacityError,
  BacktestConflictError,
  BacktestDependencyError,
  BacktestNotFoundError,
  BacktestStorageError,
  BacktestValidationError,
  BacktestWorker,
  cancelBacktestRun,
  claimBacktestRun,
  createBacktestApi,
  createBacktestRun,
  deleteExpiredBacktestRuns,
  estimateExpectedBacktestBars,
  finalizeExpiredCancelledRuns,
  getBacktestRun,
  getBacktestResults,
  getBacktestTrades,
  isBacktestTradeSort,
  normalizeStrategyMetrics,
  parseCreateBacktestInput,
  recordBacktestResult,
  selectCompletedBacktestCandles,
  summarizeBacktestResults,
  type BacktestResultWrite,
  type BacktestRunResource,
  type BacktestTradeSort,
  type ClaimedBacktestRun,
} from '../src/backtests.ts';
import type { Db } from '../src/db.ts';
import { INTERVAL_MS, INTERVALS } from '../src/intervals.ts';
import { parseBacktestUniverse } from '../src/universe.ts';
import { aggregateCandles } from '../src/upstream/stocks.ts';
import {
  PYTHON_BACKTEST_ENGINE_VERSION,
  PythonStrategyValidationError,
} from '../src/python-runner.ts';

const sideStatistics = (
  overrides: Partial<StrategySideStatistics> = {},
): StrategySideStatistics => ({
  totalTrades: 0,
  winningTrades: 0,
  losingTrades: 0,
  netProfit: 0,
  grossProfit: 0,
  grossLoss: 0,
  returnPercentSum: 0,
  ...overrides,
});

const tradeStatistics = (
  overrides: Partial<StrategyTradeStatistics> = {},
): StrategyTradeStatistics => ({
  returnPercentSum: 10,
  winningReturnPercentSum: 15,
  losingReturnPercentSum: -5,
  largestWinner: { netProfit: 700, returnPercent: 7 },
  largestLoser: { netProfit: -500, returnPercent: -5 },
  returnQuantileSketch: {
    count: 4,
    estimated: false,
    centroids: [
      [-5, 1],
      [3, 1],
      [5, 1],
      [7, 1],
    ],
  },
  rMultipleSum: 5,
  rMultipleTrades: 4,
  maxConsecutiveWins: 3,
  maxConsecutiveLosses: 1,
  holdingBarsSum: 20,
  holdingMillisecondsSum: 20_000,
  long: sideStatistics({
    totalTrades: 3,
    winningTrades: 2,
    losingTrades: 1,
    netProfit: 700,
    grossProfit: 1_200,
    grossLoss: 500,
    returnPercentSum: 6,
  }),
  short: sideStatistics({
    totalTrades: 1,
    winningTrades: 1,
    netProfit: 300,
    grossProfit: 300,
    returnPercentSum: 4,
  }),
  ...overrides,
});

const emptyTradeStatistics = (): StrategyTradeStatistics => ({
  returnPercentSum: 0,
  winningReturnPercentSum: 0,
  losingReturnPercentSum: 0,
  largestWinner: null,
  largestLoser: null,
  returnQuantileSketch: { count: 0, estimated: false, centroids: [] },
  rMultipleSum: 0,
  rMultipleTrades: 0,
  maxConsecutiveWins: 0,
  maxConsecutiveLosses: 0,
  holdingBarsSum: 0,
  holdingMillisecondsSum: 0,
  long: sideStatistics(),
  short: sideStatistics(),
});

const metrics = (overrides: Partial<StrategyMetrics> = {}): StrategyMetrics => ({
  metricsSchemaVersion: STRATEGY_METRICS_SCHEMA_VERSION,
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
  tradeStatistics: tradeStatistics(),
  ...overrides,
});

const strategyTrade = (overrides: Partial<StrategyTrade> = {}): StrategyTrade => ({
  side: 'long',
  entryTime: Date.UTC(2026, 0, 5),
  exitTime: Date.UTC(2026, 0, 7),
  entryIndex: 0,
  exitIndex: 2,
  entryPrice: 10,
  exitPrice: 12,
  quantity: 100,
  entryCommission: 1,
  exitCommission: 1.2,
  totalCommission: 2.2,
  grossPnl: 200,
  netPnl: 197.8,
  returnPercent: 19.78,
  holdingBars: 2,
  holdingMilliseconds: 2 * INTERVAL_MS['1d'],
  initialRiskAmount: null,
  rMultiple: null,
  exitReason: 'rule',
  entryRuleLine: 2,
  exitRuleLine: 3,
  ...overrides,
});

const execution = (strategyMetrics: StrategyMetrics = metrics(), trades: StrategyTrade[] = []) => ({
  metrics: strategyMetrics,
  trades,
});

const resource = (overrides: Partial<BacktestRunResource> = {}): BacktestRunResource => ({
  id: '11111111-1111-4111-8111-111111111111',
  scope: 'selected',
  status: 'running',
  strategyLanguage: 'proscript',
  strategyHash: 'a'.repeat(64),
  engineVersion: BACKTEST_ENGINE_VERSION,
  timeframe: '1d',
  requestedBars: 3,
  startTime: null,
  endTime: null,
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
  loweredStrategySource: null,
  ...overrides,
});

const storedRunRow = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: '11111111-1111-4111-8111-111111111111',
  scope: 'selected',
  status: 'queued',
  strategy_language: 'proscript',
  strategy_source: 'strategy "test"\nenter long when close > 0',
  lowered_strategy_source: null,
  strategy_hash: createHash('sha256')
    .update('strategy "test"\nenter long when close > 0')
    .digest('hex'),
  engine_version: BACKTEST_ENGINE_VERSION,
  timeframe: '1d',
  requested_bars: 100,
  start_time: null,
  end_before: null,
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

test('create validation freezes selected targets and accepts every interval for the current universe', () => {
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
  assert.equal(selected.input.strategyLanguage, 'proscript');
  assert.equal(selected.input.startTime, null);
  assert.equal(selected.input.endTime, null);

  assert.equal(BACKTEST_MAX_BARS, 100_000);
  for (const requestedBars of [15_000, 100_000]) {
    const largeRun = parseCreateBacktestInput(
      {
        scope: 'selected',
        symbols: ['AAPL'],
        strategySource: 'strategy "test"',
        timeframe: '1m',
        requestedBars,
      },
      universe,
      123_456,
    );
    assert.equal(largeRun.input.requestedBars, requestedBars);
  }
  assert.throws(
    () =>
      parseCreateBacktestInput(
        {
          scope: 'selected',
          symbols: ['AAPL'],
          strategySource: 'strategy "test"',
          timeframe: '1m',
          requestedBars: BACKTEST_MAX_BARS + 1,
        },
        universe,
        123_456,
      ),
    (error) =>
      error instanceof BacktestValidationError &&
      new RegExp(`from 2 to ${String(BACKTEST_MAX_BARS)}`).test(error.message),
  );

  assert.deepEqual(INTERVALS, [
    '1m',
    '5m',
    '15m',
    '30m',
    '1h',
    '4h',
    '8h',
    '12h',
    '1d',
    '1w',
    '1M',
  ]);
  for (const timeframe of INTERVALS) {
    const full = parseCreateBacktestInput(
      {
        scope: 'full',
        universeVersion: universe.version,
        strategySource: 'strategy "test"',
        timeframe,
        requestedBars: 100,
      },
      universe,
      123_456,
    );
    assert.equal(full.input.timeframe, timeframe);
    assert.deepEqual(full.targets, ['AAPL', 'MSFT']);
  }
  assert.throws(
    () =>
      parseCreateBacktestInput(
        {
          scope: 'full',
          universeVersion: universe.version,
          strategySource: 'strategy "test"',
          timeframe: '2h',
          requestedBars: 100,
        },
        universe,
      ),
    (error) => error instanceof BacktestValidationError && /Invalid timeframe/.test(error.message),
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
  const python = parseCreateBacktestInput(
    {
      scope: 'selected',
      strategyLanguage: 'python',
      symbols: ['AAPL'],
      strategySource: 'from procharting import strategy',
      timeframe: '1d',
      requestedBars: 100,
    },
    universe,
    123_456,
  );
  assert.equal(python.input.strategyLanguage, 'python');
  assert.throws(
    () =>
      parseCreateBacktestInput(
        {
          scope: 'full',
          strategyLanguage: 'python',
          universeVersion: universe.version,
          strategySource: 'from procharting import strategy',
          timeframe: '1d',
          requestedBars: 100,
        },
        universe,
        123_456,
      ),
    (error) =>
      error instanceof BacktestValidationError && /selected symbols only/.test(error.message),
  );
});

test('create validation accepts paired UTC date windows and rejects malformed or future ranges', () => {
  const universe = parseBacktestUniverse('# US-listed symbols (Yahoo-normalized), 1 total\nAAPL\n');
  const now = Date.UTC(2026, 7, 8, 12);
  const startTime = Date.UTC(2026, 7, 1);
  const endTime = Date.UTC(2026, 7, 9);
  const parsed = parseCreateBacktestInput(
    {
      scope: 'selected',
      symbols: ['AAPL'],
      strategySource: 'strategy "test"',
      timeframe: '1h',
      requestedBars: 100,
      startTime,
      endTime,
    },
    universe,
    now,
  );
  assert.equal(parsed.input.startTime, startTime);
  assert.equal(parsed.input.endTime, endTime);
  assert.equal(parsed.input.asOf, now);

  const base = {
    scope: 'selected',
    symbols: ['AAPL'],
    strategySource: 'strategy "test"',
    timeframe: '1d',
    requestedBars: 100,
  } as const;
  for (const [overrides, message] of [
    [{ startTime }, /provided together/],
    [{ endTime }, /provided together/],
    [{ startTime: startTime + 1, endTime }, /UTC-midnight/],
    [{ startTime, endTime: endTime - 1 }, /UTC-midnight/],
    [{ startTime, endTime: startTime }, /earlier than endTime/],
    [
      { startTime: Date.UTC(2026, 7, 8), endTime: Date.UTC(2026, 7, 10) },
      /frozen cutoff's UTC date/,
    ],
    [{ startTime: Date.UTC(2026, 7, 9), endTime: Date.UTC(2026, 7, 10) }, /frozen cutoff/],
  ] as const) {
    assert.throws(
      () => parseCreateBacktestInput({ ...base, ...overrides }, universe, now),
      (error) => error instanceof BacktestValidationError && message.test(error.message),
    );
  }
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

test('Python admission atomically persists the exact accepted lowered ProScript', async () => {
  const pythonSource = 'from procharting import strategy, enter_long\nstrategy("Frozen")';
  const loweredSource = 'strategy "Frozen"\ninitial_capital = 25000\nenter long when close > 0';
  let compilerCalls = 0;
  let insertValues: unknown[] | undefined;
  const client = {
    query: async (text: string, values?: unknown[]) => {
      if (/count\(\*\)/.test(text)) return { rowCount: 1, rows: [{ count: 0 }] };
      if (text.includes('select * from inserted_run')) {
        insertValues = values;
        return {
          rowCount: 1,
          rows: [
            storedRunRow({
              id: values?.[0],
              strategy_language: values?.[12],
              strategy_source: values?.[2],
              lowered_strategy_source: values?.[13],
              strategy_hash: values?.[3],
              engine_version: values?.[4],
            }),
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    },
    on: () => {},
    off: () => {},
    release: () => {},
  };
  const db = {
    query: async () => ({ rowCount: 1, rows: [{ count: 0 }] }),
    connect: async () => client,
  } as unknown as Db;

  const run = await createBacktestRun(
    db,
    {
      scope: 'selected',
      strategyLanguage: 'python',
      symbols: ['AAPL'],
      universeVersion: 'test-version',
      strategySource: pythonSource,
      timeframe: '1d',
      requestedBars: 100,
      asOf: 123_456,
    },
    ['AAPL'],
    8,
    {
      engineVersion: PYTHON_BACKTEST_ENGINE_VERSION,
      compile: async () => {
        compilerCalls += 1;
        return compileProScript(loweredSource);
      },
    },
  );

  assert.equal(compilerCalls, 1);
  assert.equal(run.strategyLanguage, 'python');
  assert.equal(run.engineVersion, PYTHON_BACKTEST_ENGINE_VERSION);
  assert.equal(insertValues?.[2], pythonSource);
  assert.equal(insertValues?.[12], 'python');
  assert.equal(insertValues?.[13], loweredSource);
});

test('Python runs fail closed before insertion unless the isolated compiler accepts them', async () => {
  let queryCalls = 0;
  const db = {
    query: async () => {
      queryCalls += 1;
      return { rowCount: 0, rows: [] };
    },
  } as unknown as Db;
  const input = {
    scope: 'selected',
    strategyLanguage: 'python',
    symbols: ['AAPL'],
    universeVersion: 'test-version',
    strategySource: 'import os',
    timeframe: '1d',
    requestedBars: 100,
    asOf: 123_456,
  } as const;

  await assert.rejects(
    createBacktestRun(db, input, ['AAPL']),
    (error) => error instanceof BacktestDependencyError && /not configured/.test(error.message),
  );
  await assert.rejects(
    createBacktestRun(db, input, ['AAPL'], 8, {
      engineVersion: PYTHON_BACKTEST_ENGINE_VERSION,
      compile: async () => {
        throw new PythonStrategyValidationError('Import "os" is not allowed.');
      },
    }),
    (error) =>
      error instanceof BacktestValidationError && /Import "os" is not allowed/.test(error.message),
  );
  assert.equal(queryCalls, 1, 'the cheap queue preflight may read, but validation must not insert');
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

test('v2 summaries merge per-trade, holding-period, R-multiple, and directional statistics', () => {
  const first = normalizeStrategyMetrics(
    metrics({
      netProfit: 300,
      netProfitPercent: 3,
      finalEquity: 10_300,
      maxDrawdownPercent: 4,
      totalTrades: 3,
      winningTrades: 2,
      losingTrades: 1,
      winRatePercent: 200 / 3,
      grossProfit: 500,
      grossLoss: 200,
      profitFactor: 2.5,
      tradeStatistics: tradeStatistics({
        returnPercentSum: 4,
        winningReturnPercentSum: 5,
        losingReturnPercentSum: -1,
        largestWinner: { netProfit: 300, returnPercent: 3 },
        largestLoser: { netProfit: -200, returnPercent: -1 },
        returnQuantileSketch: {
          count: 3,
          estimated: false,
          centroids: [
            [-1, 1],
            [2, 1],
            [3, 1],
          ],
        },
        rMultipleSum: 3.5,
        rMultipleTrades: 2,
        maxConsecutiveWins: 2,
        maxConsecutiveLosses: 1,
        holdingBarsSum: 9,
        holdingMillisecondsSum: 9_000,
        long: sideStatistics({
          totalTrades: 2,
          winningTrades: 1,
          losingTrades: 1,
          netProfit: 100,
          grossProfit: 300,
          grossLoss: 200,
          returnPercentSum: 1,
        }),
        short: sideStatistics({
          totalTrades: 1,
          winningTrades: 1,
          netProfit: 200,
          grossProfit: 200,
          returnPercentSum: 3,
        }),
      }),
    }),
  );
  const second = normalizeStrategyMetrics(
    metrics({
      initialCapital: 20_000,
      finalEquity: 20_600,
      netProfit: 600,
      netProfitPercent: 3,
      maxDrawdownPercent: 6,
      totalTrades: 2,
      winningTrades: 1,
      losingTrades: 1,
      winRatePercent: 50,
      grossProfit: 900,
      grossLoss: 300,
      profitFactor: 3,
      tradeStatistics: tradeStatistics({
        returnPercentSum: 4,
        winningReturnPercentSum: 6,
        losingReturnPercentSum: -2,
        largestWinner: { netProfit: 900, returnPercent: 6 },
        largestLoser: { netProfit: -300, returnPercent: -2 },
        returnQuantileSketch: {
          count: 2,
          estimated: true,
          centroids: [
            [-2, 1],
            [6, 1],
          ],
        },
        rMultipleSum: 1.5,
        rMultipleTrades: 1,
        maxConsecutiveWins: 1,
        maxConsecutiveLosses: 1,
        holdingBarsSum: 11,
        holdingMillisecondsSum: 11_000,
        long: sideStatistics({
          totalTrades: 1,
          winningTrades: 1,
          netProfit: 900,
          grossProfit: 900,
          returnPercentSum: 6,
        }),
        short: sideStatistics({
          totalTrades: 1,
          losingTrades: 1,
          netProfit: -300,
          grossLoss: 300,
          returnPercentSum: -2,
        }),
      }),
    }),
  );

  const summary = summarizeBacktestResults(3, [
    { status: 'success', metrics: first },
    { status: 'success', metrics: second },
    { status: 'error', metrics: null },
  ]);

  assert.equal(summary.summarySchemaVersion, 2);
  assert.equal(summary.tradeStatisticsComplete, true);
  assert.equal(summary.netProfit, 900);
  assert.equal(summary.totalTrades, 5);
  assert.equal(summary.winningTrades, 3);
  assert.equal(summary.losingTrades, 2);
  assert.equal(summary.profitFactor, 2.8);
  assert.deepEqual(summary.averageWinner, { netProfit: 1_400 / 3, returnPercent: 11 / 3 });
  assert.deepEqual(summary.averageLoser, { netProfit: -250, returnPercent: -1.5 });
  assert.deepEqual(summary.largestWinner, { netProfit: 900, returnPercent: 6 });
  assert.deepEqual(summary.largestLoser, { netProfit: -300, returnPercent: -2 });
  assert.equal(summary.averageTradeReturnPercent, 1.6);
  assert.equal(summary.medianTradeReturnPercent, 2);
  assert.equal(summary.medianTradeReturnEstimated, true);
  assert.equal(summary.expectancy, 180);
  assert.equal(summary.averageRMultiple, 5 / 3);
  assert.equal(summary.rMultipleTrades, 3);
  assert.equal(summary.maxConsecutiveWins, 2);
  assert.equal(summary.maxConsecutiveLosses, 1);
  assert.equal(summary.averageHoldingBars, 4);
  assert.equal(summary.averageHoldingMilliseconds, 4_000);
  assert.deepEqual(summary.longPerformance, {
    netProfit: 1_000,
    totalTrades: 3,
    winningTrades: 2,
    losingTrades: 1,
    winRatePercent: (2 / 3) * 100,
    averageReturnPercent: 7 / 3,
    profitFactor: 6,
    profitFactorState: 'finite',
  });
  assert.deepEqual(summary.shortPerformance, {
    netProfit: -100,
    totalTrades: 2,
    winningTrades: 1,
    losingTrades: 1,
    winRatePercent: 50,
    averageReturnPercent: 0.5,
    profitFactor: 2 / 3,
    profitFactorState: 'finite',
  });
});

test('aggregate and directional profit factors preserve finite, infinite, and undefined states', () => {
  const finite = summarizeBacktestResults(1, [
    { status: 'success', metrics: normalizeStrategyMetrics(metrics()) },
  ]);
  assert.deepEqual(
    [
      finite.profitFactorState,
      finite.longPerformance?.profitFactorState,
      finite.shortPerformance?.profitFactorState,
    ],
    ['finite', 'finite', 'infinite'],
  );

  const infinite = summarizeBacktestResults(1, [
    {
      status: 'success',
      metrics: normalizeStrategyMetrics(
        metrics({
          netProfit: 500,
          finalEquity: 10_500,
          netProfitPercent: 5,
          totalTrades: 1,
          winningTrades: 1,
          losingTrades: 0,
          winRatePercent: 100,
          grossProfit: 500,
          grossLoss: 0,
          profitFactor: Number.POSITIVE_INFINITY,
          tradeStatistics: tradeStatistics({
            returnPercentSum: 5,
            winningReturnPercentSum: 5,
            losingReturnPercentSum: 0,
            largestWinner: { netProfit: 500, returnPercent: 5 },
            largestLoser: null,
            returnQuantileSketch: { count: 1, estimated: false, centroids: [[5, 1]] },
            rMultipleSum: 1,
            rMultipleTrades: 1,
            maxConsecutiveWins: 1,
            maxConsecutiveLosses: 0,
            holdingBarsSum: 1,
            holdingMillisecondsSum: 1_000,
            long: sideStatistics({
              totalTrades: 1,
              winningTrades: 1,
              netProfit: 500,
              grossProfit: 500,
              returnPercentSum: 5,
            }),
            short: sideStatistics(),
          }),
        }),
      ),
    },
  ]);
  assert.equal(infinite.profitFactorState, 'infinite');
  assert.equal(infinite.longPerformance?.profitFactorState, 'infinite');
  assert.equal(infinite.shortPerformance?.profitFactorState, 'undefined');

  const undefinedFactor = summarizeBacktestResults(1, [
    {
      status: 'success',
      metrics: normalizeStrategyMetrics(
        metrics({
          finalEquity: 10_000,
          netProfit: 0,
          netProfitPercent: 0,
          totalTrades: 0,
          winningTrades: 0,
          losingTrades: 0,
          winRatePercent: 0,
          grossProfit: 0,
          grossLoss: 0,
          profitFactor: null,
          tradeStatistics: emptyTradeStatistics(),
        }),
      ),
    },
  ]);
  assert.equal(undefinedFactor.profitFactorState, 'undefined');
  assert.equal(undefinedFactor.longPerformance?.profitFactorState, 'undefined');
  assert.equal(undefinedFactor.shortPerformance?.profitFactorState, 'undefined');
});

test('mixed, malformed, and cross-field-inconsistent successful rows fail closed for v2 statistics', () => {
  const current = normalizeStrategyMetrics(metrics());
  const legacy = {
    ...normalizeStrategyMetrics(
      metrics({
        finalEquity: 9_800,
        netProfit: -200,
        netProfitPercent: -2,
        totalTrades: 2,
        winningTrades: 1,
        losingTrades: 1,
        winRatePercent: 50,
        grossProfit: 100,
        grossLoss: 300,
        profitFactor: 1 / 3,
      }),
    ),
  } as Record<string, unknown>;
  delete legacy.metricsSchemaVersion;
  delete legacy.tradeStatistics;

  const mixed = summarizeBacktestResults(2, [
    { status: 'success', metrics: current },
    { status: 'success', metrics: legacy },
  ]);
  assert.equal(mixed.tradeStatisticsComplete, false);
  assert.equal(mixed.netProfit, 800);
  assert.equal(mixed.totalTrades, 6);
  assert.equal(mixed.profitFactor, 2);
  assert.deepEqual(mixed.averageWinner, { netProfit: 400, returnPercent: null });
  assert.deepEqual(mixed.averageLoser, { netProfit: -400, returnPercent: null });
  assert.equal(mixed.expectancy, 800 / 6);
  assert.equal(mixed.averageTradeReturnPercent, null);
  assert.equal(mixed.medianTradeReturnPercent, null);
  assert.equal(mixed.averageRMultiple, null);
  assert.equal(mixed.longPerformance, null);
  assert.equal(mixed.shortPerformance, null);

  const malformed = summarizeBacktestResults(2, [
    { status: 'success', metrics: current },
    { status: 'success', metrics: { unexpected: true } },
  ]);
  assert.equal(malformed.succeeded, 1);
  assert.equal(malformed.tradeStatisticsComplete, false);

  const inconsistent = structuredClone(current);
  inconsistent.tradeStatistics.long.netProfit += 1;
  const reconciled = summarizeBacktestResults(1, [{ status: 'success', metrics: inconsistent }]);
  assert.equal(reconciled.succeeded, 1);
  assert.equal(reconciled.tradeStatisticsComplete, false);
  assert.equal(reconciled.longPerformance, null);

  const mismatchedSketchWeight = structuredClone(current);
  mismatchedSketchWeight.tradeStatistics.returnQuantileSketch.centroids[0]![1] += 1;
  assert.equal(
    summarizeBacktestResults(1, [{ status: 'success', metrics: mismatchedSketchWeight }])
      .tradeStatisticsComplete,
    false,
  );

  const negativeSideGross = structuredClone(current);
  negativeSideGross.tradeStatistics.long.grossProfit = -1;
  negativeSideGross.tradeStatistics.short.grossProfit = current.grossProfit + 1;
  assert.equal(
    summarizeBacktestResults(1, [{ status: 'success', metrics: negativeSideGross }])
      .tradeStatisticsComplete,
    false,
  );
});

test('worker compiles once, resumes only missing targets, and writes metrics with trades', async () => {
  let compileCalls = 0;
  let runCalls = 0;
  let claimCalls = 0;
  const writes: BacktestResultWrite[] = [];
  let finalized: { cancelled: boolean; portfolioInitialCapital: number | undefined } | null = null;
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
      finalize: async (_run, _worker, cancelled, portfolioInitialCapital) => {
        finalized = { cancelled, portfolioInitialCapital };
      },
      fail: async () => assert.fail('valid source must not fail the run'),
      compile: (source) => {
        compileCalls += 1;
        return compileProScript(source);
      },
      run: (program) => {
        runCalls += 1;
        assert.equal(program.initialCapital, 5_000);
        return execution(metrics({ profitFactor: Number.POSITIVE_INFINITY }), [strategyTrade()]);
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
  assert.deepEqual(writes[0]!.trades, [strategyTrade()]);
  assert.deepEqual(finalized, { cancelled: false, portfolioInitialCapital: 10_000 });
});

test('worker executes the frozen lowered Python source and preserves portfolio capital', async () => {
  let proscriptCompileCalls = 0;
  let finalizedCapital: number | undefined;
  const loweredSource =
    'strategy "Frozen Python"\ninitial_capital = 10000\nenter long when close > 0';
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const worker = new BacktestWorker(db, {
    dependencies: {
      cleanupExpiredRuns: async () => 0,
      finalizeExpiredCancellations: async () => {},
      claim: async () =>
        claimed({
          engineVersion: PYTHON_BACKTEST_ENGINE_VERSION,
          strategyLanguage: 'python',
          strategySource: 'this original Python must never reach ProScript',
          loweredStrategySource: loweredSource,
        }),
      compile: (source) => {
        proscriptCompileCalls += 1;
        assert.equal(source, loweredSource);
        return compileProScript(source);
      },
      pendingTargets: async () => [],
      renew: async () => ({ cancellationRequested: false }),
      finalize: async (_run, _workerId, _cancelled, capital) => {
        finalizedCapital = capital;
      },
      fail: async () => {
        throw new Error('Python compilation should not fail.');
      },
    },
  });

  assert.equal(await worker.runOnce(), true);
  assert.equal(proscriptCompileCalls, 1);
  assert.equal(finalizedCapital, 10_000);
});

test('worker fails closed when a Python run has no frozen lowered source', async () => {
  let failure = '';
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const worker = new BacktestWorker(db, {
    dependencies: {
      cleanupExpiredRuns: async () => 0,
      finalizeExpiredCancellations: async () => {},
      claim: async () =>
        claimed({
          engineVersion: PYTHON_BACKTEST_ENGINE_VERSION,
          strategyLanguage: 'python',
          loweredStrategySource: null,
        }),
      fail: async (_id, _workerId, error) => {
        failure = error instanceof Error ? error.message : String(error);
      },
    },
  });

  assert.equal(await worker.runOnce(), true);
  assert.match(failure, /missing its frozen lowered strategy source/);
});

test('worker fails closed when frozen language and engine metadata disagree', async () => {
  let failure = '';
  let compiled = false;
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const worker = new BacktestWorker(db, {
    dependencies: {
      cleanupExpiredRuns: async () => 0,
      finalizeExpiredCancellations: async () => {},
      claim: async () => claimed({ strategyLanguage: 'python' }),
      compile: () => {
        compiled = true;
        return {} as never;
      },
      fail: async (_id, _workerId, error) => {
        failure = error instanceof Error ? error.message : String(error);
      },
    },
  });

  assert.equal(await worker.runOnce(), true);
  assert.equal(compiled, false);
  assert.match(failure, /does not match/);
});

test('portfolio capital stays in USD across target allocation, P&L, and partial summaries', async () => {
  const source = `strategy "USD portfolio"
initial_capital = 10000
commission = 0
slippage = 0
position_size = 50%
enter long when close > 0`;
  const candles = [
    { time: Date.UTC(2026, 0, 5), open: 10, high: 10, low: 10, close: 10, volume: 100 },
    { time: Date.UTC(2026, 0, 6), open: 10, high: 10, low: 10, close: 10, volume: 100 },
    { time: Date.UTC(2026, 0, 7), open: 10, high: 11, low: 10, close: 11, volume: 100 },
  ];
  const writes: BacktestResultWrite[] = [];
  let portfolioInitialCapital: number | undefined;
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const worker = new BacktestWorker(db, {
    dependencies: {
      finalizeExpiredCancellations: async () => {},
      claim: async () =>
        claimed({
          strategySource: source,
          progress: { total: 2, completed: 0, succeeded: 0, failed: 0 },
        }),
      pendingTargets: async () => [
        { ordinal: 0, symbol: 'AAPL' },
        { ordinal: 1, symbol: 'MSFT' },
      ],
      renew: async () => ({ cancellationRequested: false }),
      loadCandles: async () => candles,
      record: async (_id, _worker, _lease, write) => {
        writes.push(write);
        return true;
      },
      finalize: async (_run, _worker, _cancelled, initialCapital) => {
        portfolioInitialCapital = initialCapital;
      },
      fail: async () => assert.fail('valid USD portfolio run must not fail'),
      compile: compileProScript,
      run: runCompiledProScript,
    },
  });

  await worker.runOnce();

  assert.equal(portfolioInitialCapital, 10_000);
  assert.equal(writes.length, 2);
  for (const write of writes) {
    assert.equal(write.metrics?.initialCapital, 5_000);
    assert.equal(write.metrics?.netProfit, 250);
    assert.equal(write.metrics?.netProfitPercent, 5);
    assert.equal(write.trades[0]?.quantity, 250);
    assert.equal(write.trades[0]?.netPnl, 250);
  }

  const complete = summarizeBacktestResults(2, writes, portfolioInitialCapital);
  assert.equal(complete.netProfit, 500);
  assert.equal(complete.capitalWeightedReturnPercent, 5);

  const partial = summarizeBacktestResults(
    2,
    [writes[0]!, { status: 'error', metrics: null }],
    portfolioInitialCapital,
  );
  assert.equal(partial.netProfit, 250);
  assert.equal(partial.capitalWeightedReturnPercent, 2.5);
});

test('cancelling before execution keeps the full USD budget in the final summary', async () => {
  let finalized: { cancelled: boolean; initialCapital: number | undefined } | null = null;
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const worker = new BacktestWorker(db, {
    dependencies: {
      finalizeExpiredCancellations: async () => {},
      claim: async () => claimed(),
      pendingTargets: async () => [{ ordinal: 0, symbol: 'AAPL' }],
      renew: async () => ({ cancellationRequested: true }),
      loadCandles: async () => assert.fail('cancelled target must not load candles'),
      record: async () => assert.fail('cancelled target must not be stored'),
      finalize: async (_run, _worker, cancelled, initialCapital) => {
        finalized = { cancelled, initialCapital };
      },
      fail: async () => assert.fail('cancellation is not a run failure'),
      compile: compileProScript,
      run: () => assert.fail('cancelled target must not execute'),
    },
  });

  await worker.runOnce();
  assert.deepEqual(finalized, { cancelled: true, initialCapital: 10_000 });
});

test('legacy runs resume with their original independent per-symbol capital', async () => {
  let executedInitialCapital = 0;
  let finalizedInitialCapital: number | undefined = Number.NaN;
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const worker = new BacktestWorker(db, {
    dependencies: {
      finalizeExpiredCancellations: async () => {},
      claim: async () => claimed({ engineVersion: 'proscript-v1' }),
      pendingTargets: async () => [{ ordinal: 1, symbol: 'MSFT' }],
      renew: async () => ({ cancellationRequested: false }),
      loadCandles: async () => [
        { time: Date.UTC(2026, 0, 5), open: 10, high: 10, low: 10, close: 10, volume: 100 },
        { time: Date.UTC(2026, 0, 6), open: 10, high: 10, low: 10, close: 10, volume: 100 },
      ],
      record: async () => true,
      finalize: async (_run, _worker, _cancelled, initialCapital) => {
        finalizedInitialCapital = initialCapital;
      },
      fail: async () => assert.fail('supported legacy runs must remain resumable'),
      compile: compileProScript,
      run: (program) => {
        executedInitialCapital = program.initialCapital;
        return execution();
      },
    },
  });

  await worker.runOnce();
  assert.equal(executedInitialCapital, 10_000);
  assert.equal(finalizedInitialCapital, undefined);
});

test('worker loads two guard rows and executes a 15,000-bar completed aggregate window', async () => {
  const requestedBars = 15_000;
  const boundary = Date.UTC(2026, 6, 1, 16);
  const ascending = Array.from({ length: requestedBars + 2 }, (_, index) => ({
    time: boundary + (index - requestedBars - 1) * INTERVAL_MS['4h'],
    open: index + 1,
    high: index + 1,
    low: index + 1,
    close: index + 1,
    volume: 1,
  }));
  let selectedLimit = 0;
  let executedWindow: { count: number; first: number; last: number } | null = null;
  let recorded: BacktestResultWrite | null = null;
  const db = {
    query: async (text: string, values?: unknown[]) => {
      assert.match(text, /from public\.market_candles/);
      selectedLimit = Number(values?.[4] ?? 0);
      return { rowCount: ascending.length, rows: [...ascending].reverse() };
    },
  } as unknown as Db;
  const worker = new BacktestWorker(db, {
    dependencies: {
      cleanupExpiredRuns: async () => 0,
      finalizeExpiredCancellations: async () => {},
      claim: async () =>
        claimed({
          timeframe: '4h',
          requestedBars,
          asOf: boundary + 30 * 60_000,
          progress: { total: 1, completed: 0, succeeded: 0, failed: 0 },
        }),
      pendingTargets: async () => [{ ordinal: 0, symbol: 'AAPL' }],
      renew: async () => ({ cancellationRequested: false }),
      record: async (_id, _worker, _lease, write) => {
        recorded = write;
        return true;
      },
      finalize: async () => {},
      fail: async () => assert.fail('the guarded cache window must remain executable'),
      compile: () => ({}) as never,
      run: (_program, candles) => {
        executedWindow = {
          count: candles.length,
          first: candles[0]!.close,
          last: candles.at(-1)!.close,
        };
        return execution();
      },
    },
  });

  await worker.runOnce();
  assert.equal(selectedLimit, requestedBars + 2);
  assert.deepEqual(executedWindow, { count: requestedBars, first: 1, last: requestedBars });
  assert.deepEqual(
    recorded && {
      status: recorded.status,
      barsUsed: recorded.barsUsed,
      historyStart: recorded.historyStart,
      historyEnd: recorded.historyEnd,
    },
    {
      status: 'success',
      barsUsed: requestedBars,
      historyStart: ascending[0]!.time,
      historyEnd: ascending[requestedBars - 1]!.time,
    },
  );
});

test('worker queries through the historical window end instead of the later frozen cutoff', async () => {
  const startTime = Date.UTC(2026, 7, 3);
  const endTime = Date.UTC(2026, 7, 5);
  let selectedEnd = 0;
  let executedCloses: number[] = [];
  const rows = [3, 4].map((day) => ({
    time: Date.UTC(2026, 7, day, 13, 30),
    open: day,
    high: day,
    low: day,
    close: day,
    volume: 1,
  }));
  const db = {
    query: async (text: string, values?: unknown[]) => {
      assert.match(text, /from public\.market_candles/);
      selectedEnd = Number(values?.[3] ?? 0);
      return { rowCount: rows.length, rows: [...rows].reverse() };
    },
  } as unknown as Db;
  const worker = new BacktestWorker(db, {
    dependencies: {
      cleanupExpiredRuns: async () => 0,
      finalizeExpiredCancellations: async () => {},
      claim: async () =>
        claimed({
          timeframe: '1d',
          requestedBars: 2,
          startTime,
          endTime,
          asOf: Date.UTC(2026, 7, 10),
          progress: { total: 1, completed: 0, succeeded: 0, failed: 0 },
        }),
      pendingTargets: async () => [{ ordinal: 0, symbol: 'AAPL' }],
      renew: async () => ({ cancellationRequested: false }),
      record: async () => true,
      finalize: async () => {},
      fail: async () => assert.fail('the historical date window must remain executable'),
      compile: () => ({}) as never,
      run: (_program, candles) => {
        executedCloses = candles.map((candle) => candle.close);
        return execution();
      },
    },
  });

  await worker.runOnce();
  assert.equal(selectedEnd, endTime - 1);
  assert.deepEqual(executedCloses, [3, 4]);
});

test('selected dated runs trust actual cached bars over the scheduled-session estimate', async () => {
  const startTime = Date.UTC(1990, 0, 15);
  const endTime = Date.UTC(1990, 0, 17);
  const candles = [15, 16].map((day) => ({
    time: Date.UTC(1990, 0, day, 14, 30),
    open: day,
    high: day,
    low: day,
    close: day,
    volume: 1,
  }));
  const writes: BacktestResultWrite[] = [];
  let runCalls = 0;
  const db = { query: async () => ({ rowCount: 0, rows: [] }) } as unknown as Db;
  const worker = new BacktestWorker(db, {
    dependencies: {
      cleanupExpiredRuns: async () => 0,
      finalizeExpiredCancellations: async () => {},
      claim: async () =>
        claimed({
          timeframe: '1d',
          requestedBars: 1_000,
          startTime,
          endTime,
          asOf: Date.UTC(1990, 0, 18),
          progress: { total: 1, completed: 0, succeeded: 0, failed: 0 },
        }),
      pendingTargets: async () => [{ ordinal: 0, symbol: 'AAPL' }],
      renew: async () => ({ cancellationRequested: false }),
      loadCandles: async () => candles,
      record: async (_id, _worker, _lease, write) => {
        writes.push(write);
        return true;
      },
      finalize: async () => {},
      fail: async () => assert.fail('actual cached candles must remain authoritative'),
      compile: () => ({}) as never,
      run: () => {
        runCalls += 1;
        return execution();
      },
    },
  });

  assert.equal(
    estimateExpectedBacktestBars('1d', 1_000, startTime, endTime, Date.UTC(1990, 0, 18)),
    1,
  );
  await worker.runOnce();
  assert.equal(runCalls, 1);
  assert.equal(writes[0]!.status, 'success');
  assert.equal(writes[0]!.barsUsed, 2);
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
      run: () => execution(),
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
      run: () => execution(),
    },
  });

  await assert.rejects(worker.runOnce(), BacktestStorageError);
  assert.equal(recorded, false);
});

test('full-universe intraday rows enforce the 90% coverage threshold exactly', async () => {
  const writes: BacktestResultWrite[] = [];
  const start = Date.UTC(2026, 0, 1);
  const candles = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      time: start + index * INTERVAL_MS['1m'],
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
          timeframe: '1m',
          requestedBars: 10,
          asOf: start + 20 * INTERVAL_MS['1m'],
          progress: { total: 2, completed: 0, succeeded: 0, failed: 0 },
        }),
      pendingTargets: async () => [
        { ordinal: 0, symbol: 'EIGHT' },
        { ordinal: 1, symbol: 'NINE' },
      ],
      renew: async () => ({ cancellationRequested: false }),
      loadCandles: async (_run, symbol) => candles(symbol === 'NINE' ? 9 : 8),
      record: async (_id, _worker, _lease, write) => {
        writes.push(write);
        return true;
      },
      finalize: async () => {},
      fail: async () => assert.fail('coverage is a symbol error, not a run failure'),
      compile: () => ({}) as never,
      run: () => execution(),
    },
  });

  assert.equal(BACKTEST_FULL_MIN_COVERAGE, 0.9);
  await worker.runOnce();
  assert.equal(writes.length, 2);
  assert.equal(writes[0]!.status, 'error');
  assert.equal(writes[0]!.barsUsed, 8);
  assert.equal(writes[0]!.historyStart, candles(8)[0]!.time);
  assert.equal(writes[0]!.historyEnd, candles(8).at(-1)!.time);
  assert.equal(writes[0]!.metrics, null);
  assert.deepEqual(writes[0]!.trades, []);
  assert.match(writes[0]!.error ?? '', /9 required \(90% coverage\)/);
  assert.equal(writes[1]!.status, 'success');
  assert.equal(writes[1]!.barsUsed, 9);
  assert.equal(writes[1]!.metrics?.netProfitPercent, 10);
});

test('dated full-universe runs use expected window bars instead of the bars cap', async () => {
  const writes: BacktestResultWrite[] = [];
  const start = Date.UTC(2026, 6, 1);
  const end = Date.UTC(2026, 6, 2);
  const opens = Array.from(
    { length: 13 },
    (_, index) => Date.UTC(2026, 6, 1, 13, 30) + index * INTERVAL_MS['30m'],
  );
  const candles = (count: number) =>
    opens.slice(0, count).map((time) => ({
      time,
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
          timeframe: '30m',
          requestedBars: 1_000,
          startTime: start,
          endTime: end,
          asOf: Date.UTC(2026, 6, 3),
          progress: { total: 2, completed: 0, succeeded: 0, failed: 0 },
        }),
      pendingTargets: async () => [
        { ordinal: 0, symbol: 'ELEVEN' },
        { ordinal: 1, symbol: 'TWELVE' },
      ],
      renew: async () => ({ cancellationRequested: false }),
      loadCandles: async (_run, symbol) => candles(symbol === 'TWELVE' ? 12 : 11),
      record: async (_id, _worker, _lease, write) => {
        writes.push(write);
        return true;
      },
      finalize: async () => {},
      fail: async () => assert.fail('coverage is a symbol error, not a run failure'),
      compile: () => ({}) as never,
      run: () => execution(),
    },
  });

  await worker.runOnce();
  assert.equal(writes[0]!.status, 'error');
  assert.match(
    writes[0]!.error ?? '',
    /12 required \(90% minimum total-row floor from a 13-bar scheduled-session estimate\)/,
  );
  assert.equal(writes[1]!.status, 'success');
});

test('expected date-window bars cover all intervals, US holidays, and early closes', () => {
  const start = Date.UTC(2026, 6, 1);
  const end = Date.UTC(2026, 7, 1);
  const asOf = Date.UTC(2026, 7, 2);
  const expected = {
    '1m': 8_400,
    '5m': 1_680,
    '15m': 560,
    '30m': 280,
    '1h': 151,
    '4h': 44,
    '8h': 43,
    '12h': 21,
    '1d': 22,
    '1w': 4,
    '1M': 1,
  } as const;
  for (const timeframe of INTERVALS) {
    assert.equal(
      estimateExpectedBacktestBars(timeframe, 10_000, start, end, asOf),
      expected[timeframe],
      timeframe,
    );
  }
});

test('unfinished intraday, daily, and monthly candles are excluded at the frozen asOf', () => {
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

  const intraday = [
    { time: Date.UTC(2026, 0, 3, 12, 0), open: 1, high: 1, low: 1, close: 1, volume: 1 },
    { time: Date.UTC(2026, 0, 3, 12, 1), open: 2, high: 2, low: 2, close: 2, volume: 1 },
  ];
  assert.deepEqual(
    selectCompletedBacktestCandles(intraday, '1m', 2, Date.UTC(2026, 0, 3, 12, 1, 30)).map(
      (candle) => candle.close,
    ),
    [1],
  );

  const monthly = [
    { time: Date.UTC(2025, 11, 1), open: 1, high: 1, low: 1, close: 1, volume: 1 },
    { time: Date.UTC(2026, 0, 1), open: 2, high: 2, low: 2, close: 2, volume: 1 },
  ];
  assert.deepEqual(
    selectCompletedBacktestCandles(monthly, '1M', 2, Date.UTC(2026, 0, 15)).map(
      (candle) => candle.close,
    ),
    [1],
  );
});

test('UTC date windows include Yahoo-style daily timestamps on both selected dates', () => {
  const candles = [5, 6, 7, 8].map((day) => ({
    time: Date.UTC(2026, 7, day, 13, 30),
    open: day,
    high: day,
    low: day,
    close: day,
    volume: 1,
  }));
  assert.deepEqual(
    selectCompletedBacktestCandles(
      candles,
      '1d',
      100,
      Date.UTC(2026, 7, 9),
      Date.UTC(2026, 7, 6),
      Date.UTC(2026, 7, 8),
    ).map((candle) => candle.close),
    [6, 7],
  );
  assert.equal(
    selectCompletedBacktestCandles(
      candles,
      '1d',
      100,
      Date.UTC(2026, 7, 7, 23, 59, 59, 999),
      Date.UTC(2026, 7, 7),
      Date.UTC(2026, 7, 8),
    ).length,
    0,
  );
  assert.equal(
    selectCompletedBacktestCandles(candles.slice(2, 3), '1d', 100, Date.UTC(2026, 7, 8)).length,
    0,
    'legacy runs keep the original timestamp-plus-one-day completion rule',
  );
  assert.equal(
    selectCompletedBacktestCandles(
      candles.slice(2, 3),
      '1d',
      100,
      Date.UTC(2026, 7, 8),
      Date.UTC(2026, 7, 7),
      Date.UTC(2026, 7, 8),
    ).length,
    1,
    'date windows use their calendar-day completion boundary',
  );
});

test('dated execution retains every completed cached provider row regardless of session', () => {
  const start = Date.UTC(2026, 7, 3);
  const end = Date.UTC(2026, 7, 4);
  const candles = [2, 14, 22].map((hour) => ({
    time: start + hour * INTERVAL_MS['1h'],
    open: hour,
    high: hour,
    low: hour,
    close: hour,
    volume: 1,
  }));

  assert.deepEqual(
    selectCompletedBacktestCandles(candles, '1h', 100, end, start, end).map(
      (candle) => candle.close,
    ),
    [2, 14, 22],
    'the scheduled-session estimator is an admission floor, not an execution filter',
  );
});

test('dated execution selects the latest 15,000 completed bars inside the UTC window', () => {
  const requestedBars = 15_000;
  const start = Date.UTC(2026, 0, 1);
  const end = start + 11 * INTERVAL_MS['1d'];
  const windowBars = (end - start) / INTERVAL_MS['1m'];
  const candles = Array.from({ length: windowBars + 2 }, (_, index) => {
    const time = start - INTERVAL_MS['1m'] + index * INTERVAL_MS['1m'];
    return { time, open: index, high: index, low: index, close: index, volume: 1 };
  });

  const selected = selectCompletedBacktestCandles(
    candles,
    '1m',
    requestedBars,
    end,
    start,
    end,
  );

  assert.equal(windowBars, 15_840);
  assert.equal(selected.length, requestedBars);
  assert.equal(selected[0]!.time, end - requestedBars * INTERVAL_MS['1m']);
  assert.equal(selected.at(-1)!.time, end - INTERVAL_MS['1m']);
  assert.ok(selected.every((candle) => candle.time >= start && candle.time < end));
});

test('legacy weekly runs keep their original timestamp-plus-seven-day close rule', () => {
  const candle = {
    time: Date.UTC(2026, 7, 3, 13, 30),
    open: 1,
    high: 1,
    low: 1,
    close: 1,
    volume: 1,
  };

  assert.equal(selectCompletedBacktestCandles([candle], '1w', 100, Date.UTC(2026, 7, 8)).length, 0);
  assert.equal(
    selectCompletedBacktestCandles(
      [candle],
      '1w',
      100,
      Date.UTC(2026, 7, 20),
      Date.UTC(2026, 7, 3),
      Date.UTC(2026, 7, 8),
    ).length,
    1,
    'date-window calendar completion must not alter legacy durable runs',
  );
});

test('dated weekly and monthly candles cannot include data after Through', () => {
  const weekly = [
    {
      time: Date.UTC(2026, 7, 3, 13, 30),
      open: 1,
      high: 1,
      low: 1,
      close: 1,
      volume: 1,
    },
  ];
  assert.equal(
    selectCompletedBacktestCandles(
      weekly,
      '1w',
      100,
      Date.UTC(2026, 7, 20),
      Date.UTC(2026, 7, 3),
      Date.UTC(2026, 7, 6),
    ).length,
    0,
  );
  assert.equal(
    selectCompletedBacktestCandles(
      weekly,
      '1w',
      100,
      Date.UTC(2026, 7, 20),
      Date.UTC(2026, 7, 3),
      Date.UTC(2026, 7, 8),
    ).length,
    1,
  );
  assert.equal(
    estimateExpectedBacktestBars(
      '1w',
      100,
      Date.UTC(2026, 7, 5),
      Date.UTC(2026, 7, 15),
      Date.UTC(2026, 7, 20),
    ),
    1,
  );

  const monthly = [
    {
      time: Date.UTC(2026, 7, 3, 13, 30),
      open: 1,
      high: 1,
      low: 1,
      close: 1,
      volume: 1,
    },
  ];
  assert.equal(
    selectCompletedBacktestCandles(
      monthly,
      '1M',
      100,
      Date.UTC(2026, 9, 1),
      Date.UTC(2026, 7, 1),
      Date.UTC(2026, 7, 16),
    ).length,
    0,
  );
  assert.equal(
    selectCompletedBacktestCandles(
      monthly,
      '1M',
      100,
      Date.UTC(2026, 9, 1),
      Date.UTC(2026, 7, 1),
      Date.UTC(2026, 8, 1),
    ).length,
    1,
  );
  assert.equal(
    estimateExpectedBacktestBars(
      '1M',
      100,
      Date.UTC(2026, 7, 2),
      Date.UTC(2026, 9, 1),
      Date.UTC(2026, 9, 2),
    ),
    1,
    'an August period that starts before From is excluded; September remains',
  );
});

test('dated weekly and monthly rows are canonicalized and deduplicated by period', () => {
  const duplicateRows = [
    {
      time: Date.UTC(2026, 7, 3, 13, 30),
      open: 1,
      high: 2,
      low: 1,
      close: 2,
      volume: 1,
    },
    {
      time: Date.UTC(2026, 7, 7, 20),
      open: 1,
      high: 3,
      low: 1,
      close: 3,
      volume: 2,
    },
  ];
  const weekly = selectCompletedBacktestCandles(
    duplicateRows,
    '1w',
    100,
    Date.UTC(2026, 7, 20),
    Date.UTC(2026, 7, 3),
    Date.UTC(2026, 7, 8),
  );
  assert.equal(weekly.length, 1);
  assert.equal(weekly[0]!.time, Date.UTC(2026, 7, 3));
  assert.equal(weekly[0]!.close, 2);

  const monthly = selectCompletedBacktestCandles(
    [
      { ...duplicateRows[0]!, time: Date.UTC(2026, 7, 1, 4) },
      { ...duplicateRows[1]!, time: Date.UTC(2026, 7, 7, 20) },
    ],
    '1M',
    100,
    Date.UTC(2026, 9, 1),
    Date.UTC(2026, 7, 1),
    Date.UTC(2026, 8, 1),
  );
  assert.equal(monthly.length, 1);
  assert.equal(monthly[0]!.time, Date.UTC(2026, 7, 1));
  assert.equal(monthly[0]!.close, 2);
});

test('date-window estimation stops at the requested cap across decades', () => {
  assert.equal(
    estimateExpectedBacktestBars(
      '1m',
      15_000,
      Date.UTC(1970, 0, 2),
      Date.UTC(2026, 7, 9),
      Date.UTC(2026, 7, 8, 12),
    ),
    15_000,
  );
  assert.equal(
    estimateExpectedBacktestBars(
      '1d',
      1_000,
      Date.UTC(2026, 6, 4),
      Date.UTC(2026, 6, 6),
      Date.UTC(2026, 6, 10),
    ),
    0,
  );
  assert.equal(
    estimateExpectedBacktestBars(
      '1M',
      1_000,
      Date.UTC(2026, 6, 1),
      Date.UTC(2026, 7, 1),
      Date.UTC(2026, 8, 1),
    ),
    1,
  );
});

test('every interval is excluded until its exact safe close boundary', () => {
  const start = Date.UTC(2024, 1, 1);
  const candles = [{ time: start, open: 1, high: 1, low: 1, close: 1, volume: 1 }];

  for (const timeframe of INTERVALS) {
    const safeClose =
      timeframe === '1M'
        ? Date.UTC(2024, 2, 1)
        : start +
          INTERVAL_MS[timeframe] +
          (timeframe === '4h' || timeframe === '8h' || timeframe === '12h' ? INTERVAL_MS['1h'] : 0);
    assert.equal(selectCompletedBacktestCandles(candles, timeframe, 1, safeClose - 1).length, 0);
    assert.equal(selectCompletedBacktestCandles(candles, timeframe, 1, safeClose).length, 1);
  }
});

test('derived hourly aggregates filter overlapping unsafe rows and prevent constituent lookahead', () => {
  const start = Date.UTC(2026, 6, 1, 12);
  for (const timeframe of ['4h', '8h', '12h'] as const) {
    const duration = INTERVAL_MS[timeframe];
    const candles = [
      { time: start, open: 1, high: 1, low: 1, close: 1, volume: 1 },
      { time: start + duration, open: 2, high: 2, low: 2, close: 2, volume: 1 },
    ];
    assert.equal(
      selectCompletedBacktestCandles(candles, timeframe, 2, start + duration + 30 * 60_000).length,
      0,
    );
    assert.deepEqual(
      selectCompletedBacktestCandles(
        candles,
        timeframe,
        2,
        start + duration + INTERVAL_MS['1h'],
      ).map((candle) => candle.close),
      [1],
    );
  }

  const hourly = [13, 14, 15].map((hour, index) => ({
    time: Date.UTC(2026, 6, 1, hour, 30),
    open: index + 1,
    high: index + 1,
    low: index + 1,
    close: index + 1,
    volume: 1,
  }));
  const aggregated = aggregateCandles(hourly, INTERVAL_MS['4h']);
  assert.equal(aggregated[0]!.time, start);
  assert.equal(
    selectCompletedBacktestCandles(aggregated, '4h', 1, Date.UTC(2026, 6, 1, 16, 30)).length,
    0,
  );
  assert.equal(
    selectCompletedBacktestCandles(aggregated, '4h', 1, Date.UTC(2026, 6, 1, 17)).length,
    1,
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
    start_time: Date.UTC(2025, 0, 1),
    end_before: Date.UTC(2026, 0, 1),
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
    startTime: existing.start_time,
    endTime: existing.end_before,
    asOf: 123_456,
  };

  const retry = await api.create(payload);
  assert.equal(retry.id, existing.id);
  assert.equal(retry.universeVersion, 'us-previous-version');

  await assert.rejects(
    api.create({ ...payload, strategySource: 'strategy "Different"\nenter long when close > 0' }),
    (error) => error instanceof BacktestConflictError && /different backtest/.test(error.message),
  );
  await assert.rejects(
    api.create({ ...payload, timeframe: '1h' }),
    (error) => error instanceof BacktestConflictError && /different backtest/.test(error.message),
  );
  await assert.rejects(
    api.create({ ...payload, startTime: Date.UTC(2025, 0, 2) }),
    (error) => error instanceof BacktestConflictError && /different backtest/.test(error.message),
  );
  await assert.rejects(
    api.create({ ...payload, endTime: Date.UTC(2025, 11, 31) }),
    (error) => error instanceof BacktestConflictError && /different backtest/.test(error.message),
  );
  await assert.rejects(
    api.create({ ...payload, startTime: undefined, endTime: undefined }),
    (error) => error instanceof BacktestConflictError && /different backtest/.test(error.message),
  );
});

test('report exports require a terminal run with at least one processed result', async () => {
  const universe = parseBacktestUniverse('# US-listed symbols (Yahoo-normalized), 1 total\nAAPL\n');
  let row = storedRunRow();
  const db = {
    query: async () => ({ rowCount: 1, rows: [row] }),
  } as unknown as Db;
  const api = createBacktestApi(db, universe);
  const signal = new AbortController().signal;

  await assert.rejects(
    api.validateExport(String(row.id), signal),
    (error) => error instanceof BacktestConflictError && /still running/u.test(error.message),
  );

  row = storedRunRow({
    status: 'cancelled',
    completed_at: new Date('2026-01-01T00:03:00.000Z'),
  });
  await assert.rejects(
    api.exportReport(String(row.id), 'csv', signal),
    (error) =>
      error instanceof BacktestConflictError && /no processed results/u.test(error.message),
  );

  row = storedRunRow({
    status: 'cancelled',
    completed_count: 1,
    succeeded_count: 1,
    completed_at: new Date('2026-01-01T00:03:00.000Z'),
  });
  await api.validateExport(String(row.id), signal);
  const report = await api.exportReport(String(row.id), 'csv', signal);
  assert.equal(report.contentType, 'text/csv; charset=utf-8');
  assert.match(
    report.filename,
    new RegExp(`^procharting-backtest-${row.id}-\\d{4}-\\d{2}-\\d{2}\\.csv$`, 'u'),
  );
  report.stream.destroy();

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(api.validateExport(String(row.id), aborted.signal), {
    name: 'AbortError',
  });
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

test('unique-constraint retry races reject changed frozen date boundaries', async () => {
  const startTime = Date.UTC(2025, 0, 1);
  const endTime = Date.UTC(2026, 0, 1);
  let call = 0;
  const db = {
    query: async () => {
      call += 1;
      if (call === 1) throw { code: '23505', constraint: 'strategy_backtest_runs_pkey' };
      return {
        rowCount: 1,
        rows: [
          storedRunRow({
            scope: 'full',
            start_time: startTime,
            end_before: endTime + INTERVAL_MS['1d'],
          }),
        ],
      };
    },
  } as unknown as Db;

  await assert.rejects(
    createBacktestRun(
      db,
      {
        requestId: '11111111-1111-4111-8111-111111111111',
        scope: 'full',
        universeVersion: 'test-version',
        strategySource: 'strategy "test"\nenter long when close > 0',
        timeframe: '1d',
        requestedBars: 100,
        startTime,
        endTime,
        asOf: Date.UTC(2026, 0, 2),
      },
      ['AAPL'],
    ),
    (error) => error instanceof BacktestConflictError && /different backtest/.test(error.message),
  );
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
    on: () => {},
    off: () => {},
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
    on: () => {},
    off: () => {},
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

test('trade ledger count and ordered page share one snapshot', async () => {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  const firstTrade = strategyTrade();
  const secondTrade = strategyTrade({
    side: 'short',
    entryTime: Date.UTC(2026, 0, 8),
    exitTime: Date.UTC(2026, 0, 9),
    entryIndex: 3,
    exitIndex: 4,
    netPnl: -25,
    exitReason: 'stop',
  });
  const db = {
    query: async (text: string, values?: unknown[]) => {
      calls.push({ text, values });
      if (text.includes('select * from public.strategy_backtest_runs')) {
        return { rowCount: 1, rows: [storedRunRow()] };
      }
      assert.equal(calls.length, 2, 'trade count and page must use one database statement');
      return {
        rowCount: 2,
        rows: [
          { count: 4, symbol: 'MSFT', trade_ordinal: 0, trade: firstTrade },
          { count: 4, symbol: 'MSFT', trade_ordinal: 1, trade: JSON.stringify(secondTrade) },
        ],
      };
    },
  } as unknown as Db;

  const page = await getBacktestTrades(db, '11111111-1111-4111-8111-111111111111', 1, 2, ' ms ');

  assert.equal(page.query, 'MS');
  assert.equal(page.total, 4);
  assert.equal(page.nextOffset, 3);
  assert.deepEqual(page.trades, [
    { ...firstTrade, symbol: 'MSFT', tradeOrdinal: 0 },
    { ...secondTrade, symbol: 'MSFT', tradeOrdinal: 1 },
  ]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1]!.values, [page.runId, 'MS', 1, 2]);
  assert.match(calls[1]!.text, /select count\(\*\)::int as count/);
  assert.match(calls[1]!.text, /left join lateral/);
  assert.match(calls[1]!.text, /left join public\.strategy_backtest_trades as payload/);
  assert.match(calls[1]!.text, /order by target\.ordinal asc, trade\.trade_ordinal asc/);
  assert.doesNotMatch(calls[1]!.text, /^\s*with\b/i);
  assert.doesNotMatch(calls[1]!.text, /\bmaterialized\b/i);
  const pagedSql = /left join lateral \(([\s\S]*?)\) as page on true/.exec(calls[1]!.text)?.[1];
  assert.ok(pagedSql);
  assert.match(pagedSql, /offset \$3 limit \$4/);
  assert.doesNotMatch(pagedSql, /\btrade\.trade\b/);
  assert.equal(page.sort, null);
  assert.equal(page.direction, 'asc');
});

const PAGED_SUBQUERY = /left join lateral \(([\s\S]*?)\) as page on true/;

test('sorting the trade ledger orders in the database, not in the page', async () => {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  const db = {
    query: async (text: string, values?: unknown[]) => {
      calls.push({ text, values });
      if (text.includes('select * from public.strategy_backtest_runs')) {
        return { rowCount: 1, rows: [storedRunRow()] };
      }
      return {
        rowCount: 1,
        rows: [{ count: 9, symbol: 'MSFT', trade_ordinal: 4, trade: strategyTrade() }],
      };
    },
  } as unknown as Db;

  const page = await getBacktestTrades(
    db,
    '11111111-1111-4111-8111-111111111111',
    0,
    2,
    '',
    'netPnl',
    'desc',
  );

  assert.equal(page.sort, 'netPnl');
  assert.equal(page.direction, 'desc');
  const sql = calls[1]!.text;
  // The sort has to be applied where the page is cut, so page 2 of a sorted
  // ledger is the next hundred of the sort — not the next hundred of run order
  // with a sort laid over it.
  const pagedSql = sql.match(PAGED_SUBQUERY)?.[1];
  assert.ok(pagedSql);
  assert.match(
    pagedSql,
    /order by \(trade\.trade->>'netPnl'\)::double precision desc nulls last, target\.ordinal asc, trade\.trade_ordinal asc/,
  );
  assert.match(pagedSql, /offset \$3 limit \$4/);
  // Trades holding an equal value must still resolve to one stable position, or
  // one of them shows up on two pages and another on none.
  assert.match(pagedSql, /row_number\(\) over \(order by/);
  assert.match(sql, /order by page\.sort_rank asc/);
  assert.deepEqual(calls[1]!.values, [page.runId, '', 0, 2]);
});

test('every sortable trade column maps to a fixed expression and nothing else does', async () => {
  const columns = Object.keys(BACKTEST_TRADE_SORTS) as BacktestTradeSort[];
  assert.deepEqual(columns, [
    'symbol',
    'tradeOrdinal',
    'side',
    'entryTime',
    'exitTime',
    'quantity',
    'entryPrice',
    'exitPrice',
    'totalCommission',
    'netPnl',
    'exitReason',
  ]);
  // This whitelist is the only thing between a query string and an `order by`,
  // so nothing outside it may pass — including inherited object keys.
  for (const candidate of ['', 'trade', 'netPnl desc, 1', 'NETPNL', 'toString', '__proto__']) {
    assert.equal(isBacktestTradeSort(candidate), false, candidate);
  }
  for (const column of columns) assert.equal(isBacktestTradeSort(column), true);

  const seen: string[] = [];
  const db = {
    query: async (text: string) => {
      if (text.includes('select * from public.strategy_backtest_runs')) {
        return { rowCount: 1, rows: [storedRunRow()] };
      }
      seen.push(text);
      return { rowCount: 0, rows: [] };
    },
  } as unknown as Db;
  for (const column of columns) {
    await getBacktestTrades(db, '11111111-1111-4111-8111-111111111111', 0, 1, '', column, 'asc');
  }
  for (const [index, column] of columns.entries()) {
    const pagedSql = seen[index]!.match(PAGED_SUBQUERY)?.[1];
    assert.ok(
      pagedSql?.includes(`order by ${BACKTEST_TRADE_SORTS[column]} asc nulls last`),
      column,
    );
  }
});

test('legacy stored summaries normalize conservatively as schema v1', async () => {
  const db = {
    query: async () => ({
      rowCount: 1,
      rows: [
        storedRunRow({
          status: 'completed',
          completed_count: 2,
          succeeded_count: 1,
          failed_count: 1,
          summary: JSON.stringify({
            requested: 2,
            succeeded: 1,
            failed: 1,
            profitable: 1,
            capitalWeightedReturnPercent: 5,
            medianReturnPercent: 5,
            worstDrawdownPercent: 2,
            totalTrades: 4,
            winRatePercent: 75,
            profitFactor: 3,
            profitFactorState: 'finite',
          }),
          completed_at: new Date('2026-01-01T00:01:00.000Z'),
        }),
      ],
    }),
  } as unknown as Db;

  const run = await getBacktestRun(db, resource().id);
  assert.equal(run.summary?.summarySchemaVersion, 1);
  assert.equal(run.summary?.tradeStatisticsComplete, false);
  assert.equal(run.summary?.requested, 2);
  assert.equal(run.summary?.profitFactor, 3);
  assert.deepEqual(
    {
      netProfit: run.summary?.netProfit,
      winningTrades: run.summary?.winningTrades,
      losingTrades: run.summary?.losingTrades,
      averageWinner: run.summary?.averageWinner,
      medianTradeReturnPercent: run.summary?.medianTradeReturnPercent,
      rMultipleTrades: run.summary?.rMultipleTrades,
      longPerformance: run.summary?.longPerformance,
    },
    {
      netProfit: null,
      winningTrades: null,
      losingTrades: null,
      averageWinner: null,
      medianTradeReturnPercent: null,
      rMultipleTrades: null,
      longPerformance: null,
    },
  );
});

test('public result pages never expose the internal return quantile sketch', async () => {
  const persisted = normalizeStrategyMetrics(metrics());
  const db = {
    query: async (text: string) => {
      if (text.includes('select * from public.strategy_backtest_runs')) {
        return { rowCount: 1, rows: [storedRunRow()] };
      }
      if (text.includes('count(*)')) return { rowCount: 1, rows: [{ count: 1 }] };
      return {
        rowCount: 1,
        rows: [
          {
            ordinal: 0,
            symbol: 'AAPL',
            status: 'success',
            bars_used: 100,
            history_start: 1,
            history_end: 2,
            metrics: JSON.stringify(persisted),
            error: null,
          },
        ],
      };
    },
  } as unknown as Db;

  const page = await getBacktestResults(db, resource().id, 0, 25);
  const publicMetrics = page.results[0]!.metrics;
  assert.ok(publicMetrics);
  assert.equal(publicMetrics.tradeStatistics.largestWinner?.netProfit, 700);
  assert.equal(
    Object.hasOwn(
      publicMetrics.tradeStatistics as unknown as Record<string, unknown>,
      'returnQuantileSketch',
    ),
    false,
  );
  assert.doesNotMatch(JSON.stringify(publicMetrics), /returnQuantileSketch|centroids/);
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
              strategy_language: values![12],
              strategy_source: values![2],
              strategy_hash: values![3],
              engine_version: values![4],
              timeframe: '1d',
              requested_bars: 100,
              start_time: values![7],
              end_before: values![8],
              as_of: values![9],
              universe_version: values![10],
              target_count: values![11],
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

  const startTime = Date.UTC(2025, 0, 1);
  const endTime = Date.UTC(2026, 0, 1);
  const asOf = Date.UTC(2026, 0, 2);

  await createBacktestRun(
    db,
    {
      scope: 'full',
      universeVersion: 'v1',
      strategySource: 'strategy "test"\nenter long when close > 0',
      timeframe: '1d',
      requestedBars: 100,
      startTime,
      endTime,
      asOf,
    },
    ['AAPL', 'MSFT'],
  );
  assert.match(calls[0]!.text, /with inserted_run as/);
  assert.match(calls[0]!.text, /insert into public\.strategy_backtest_targets/);
  assert.match(calls[0]!.text, /requested_bars, start_time, end_before, as_of/);
  assert.equal(calls[0]!.values?.[4], BACKTEST_ENGINE_VERSION);
  assert.deepEqual(calls[0]!.values?.slice(7), [
    startTime,
    endTime,
    asOf,
    'v1',
    2,
    'proscript',
    null,
    ['AAPL', 'MSFT'],
  ]);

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
    trades: [],
    error: 'missing cache',
  });
  assert.match(calls[2]!.text, /on conflict \(run_id, symbol\) do nothing/);
  assert.match(calls[2]!.text, /insert into public\.strategy_backtest_trades/);
  assert.match(calls[2]!.text, /lease_owner = \$2/);
  assert.match(calls[2]!.text, /completed_count = completed_count \+/);
});

test('finalization atomically stores the summary and strips internal sketches behind the lease fence', async () => {
  let finalizationSql = '';
  let finalizationValues: unknown[] | undefined;
  const persisted = normalizeStrategyMetrics(metrics());
  const db = {
    query: async (text: string, values?: unknown[]) => {
      if (text.includes('select status, metrics from public.strategy_backtest_results')) {
        return {
          rowCount: 1,
          rows: [{ status: 'success', metrics: persisted }],
        };
      }
      if (text.includes('with finalized as')) {
        finalizationSql = text;
        finalizationValues = values;
        return { rowCount: 1, rows: [] };
      }
      assert.fail(`Unexpected finalizer query: ${text}`);
    },
  } as unknown as Db;
  const worker = new BacktestWorker(db, {
    workerId: 'worker-finalizer',
    dependencies: {
      cleanupExpiredRuns: async () => 0,
      finalizeExpiredCancellations: async () => {},
      claim: async () => claimed({ progress: { total: 1, completed: 1, succeeded: 1, failed: 0 } }),
      pendingTargets: async () => [],
      renew: async () => ({ cancellationRequested: false }),
      compile: () => ({}) as never,
      fail: async () => assert.fail('valid finalization must not fail the run'),
    },
  });

  assert.equal(await worker.runOnce(), true);
  assert.match(finalizationSql, /with finalized as/);
  assert.match(
    finalizationSql,
    /where id = \$1 and status = 'running' and lease_owner = \$2\s+returning id/,
  );
  assert.match(
    finalizationSql,
    /set metrics = result\.metrics #- '\{tradeStatistics,returnQuantileSketch\}'/,
  );
  assert.match(finalizationSql, /from finalized/);
  assert.equal(finalizationValues?.[0], resource().id);
  assert.equal(finalizationValues?.[1], 'worker-finalizer');
  const summary = JSON.parse(String(finalizationValues?.[6])) as Record<string, unknown>;
  assert.equal(summary.summarySchemaVersion, 2);
  assert.equal(summary.tradeStatisticsComplete, true);
  assert.doesNotMatch(JSON.stringify(summary), /returnQuantileSketch|centroids/);
});

test('queued cancellation persists a terminal summary immediately', async () => {
  let persistedSummary: Record<string, unknown> | null = null;
  const cancelledAt = new Date('2026-01-02T00:00:00.000Z');
  const db = {
    query: async (text: string, values?: unknown[]) => {
      if (text.startsWith('update public.strategy_backtest_runs')) {
        return {
          rowCount: 1,
          rows: [
            storedRunRow({
              status: 'cancelled',
              cancel_requested_at: cancelledAt,
              completed_at: cancelledAt,
            }),
          ],
        };
      }
      if (text.includes('select status, metrics from public.strategy_backtest_results')) {
        return { rowCount: 0, rows: [] };
      }
      if (text.includes('with finalized as')) {
        persistedSummary = JSON.parse(String(values?.[4])) as Record<string, unknown>;
        return { rowCount: 1, rows: [] };
      }
      if (text.includes('select * from public.strategy_backtest_runs')) {
        return {
          rowCount: 1,
          rows: [
            storedRunRow({
              status: 'cancelled',
              summary: persistedSummary,
              cancel_requested_at: cancelledAt,
              completed_at: cancelledAt,
            }),
          ],
        };
      }
      assert.fail(`Unexpected queued-cancellation query: ${text}`);
    },
  } as unknown as Db;

  const cancelled = await cancelBacktestRun(db, resource().id);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.summary?.netProfit, 0);
  assert.equal(cancelled.summary?.capitalWeightedReturnPercent, 0);
  assert.equal(persistedSummary?.summarySchemaVersion, 2);
});

test('expired cancellation persists partial v2 P&L against the full USD budget', async () => {
  const source = `strategy "Cancelled USD portfolio"
initial_capital = 10000
commission = 0
slippage = 0
position_size = 50%
enter long when close > 0`;
  const candles = [
    { time: Date.UTC(2026, 0, 5), open: 10, high: 10, low: 10, close: 10, volume: 100 },
    { time: Date.UTC(2026, 0, 6), open: 10, high: 10, low: 10, close: 10, volume: 100 },
    { time: Date.UTC(2026, 0, 7), open: 10, high: 11, low: 10, close: 11, volume: 100 },
  ];
  const sleeveProgram = { ...compileProScript(source), initialCapital: 5_000 };
  const persisted = normalizeStrategyMetrics(runCompiledProScript(sleeveProgram, candles).metrics);
  const cancelledAt = new Date('2026-01-08T00:00:00.000Z');
  const queries: Array<{ text: string; values: unknown[] | undefined }> = [];
  const cancellationDb = {
    query: async (text: string, values?: unknown[]) => {
      queries.push({ text, values });
      if (text.startsWith('update public.strategy_backtest_runs')) {
        return { rowCount: 1, rows: [] };
      }
      if (text.includes("where status = 'cancelled'")) {
        return {
          rowCount: 1,
          rows: [
            storedRunRow({
              status: 'cancelled',
              strategy_source: source,
              target_count: 2,
              completed_count: 1,
              succeeded_count: 1,
              cancel_requested_at: cancelledAt,
              completed_at: cancelledAt,
            }),
          ],
        };
      }
      if (text.includes('select status, metrics from public.strategy_backtest_results')) {
        return { rowCount: 1, rows: [{ status: 'success', metrics: persisted }] };
      }
      if (text.includes('with finalized as')) return { rowCount: 1, rows: [] };
      assert.fail(`Unexpected expired-cancellation query: ${text}`);
    },
  } as unknown as Db;

  await finalizeExpiredCancelledRuns(cancellationDb);
  assert.match(queries[0]!.text, /status = 'running'/);
  assert.match(queries[1]!.text, /status = 'cancelled'/);
  assert.match(queries[1]!.text, /summary is null/);
  assert.match(queries[3]!.text, /with finalized as/);
  assert.match(queries[3]!.text, /status = 'cancelled' and summary is null/);
  assert.match(
    queries[3]!.text,
    /set metrics = result\.metrics #- '\{tradeStatistics,returnQuantileSketch\}'/,
  );
  assert.match(queries[3]!.text, /from finalized/);
  assert.deepEqual(queries[3]!.values?.slice(0, 4), [resource().id, 1, 1, 0]);
  const summary = JSON.parse(String(queries[3]!.values?.[4])) as Record<string, unknown>;
  assert.equal(summary.netProfit, 250);
  assert.equal(summary.capitalWeightedReturnPercent, 2.5);
});

test('Python cancellation recovery uses its frozen lowering, never the original Python', async () => {
  const loweredSource = `strategy "Cancelled frozen Python"
initial_capital = 10000
commission = 0
slippage = 0
position_size = 50%
enter long when close > 0`;
  const candles = [
    { time: Date.UTC(2026, 0, 5), open: 10, high: 10, low: 10, close: 10, volume: 100 },
    { time: Date.UTC(2026, 0, 6), open: 10, high: 10, low: 10, close: 10, volume: 100 },
    { time: Date.UTC(2026, 0, 7), open: 10, high: 11, low: 10, close: 11, volume: 100 },
  ];
  const persisted = normalizeStrategyMetrics(
    runCompiledProScript({ ...compileProScript(loweredSource), initialCapital: 5_000 }, candles)
      .metrics,
  );
  const cancelledAt = new Date('2026-01-08T00:00:00.000Z');
  let finalizationValues: unknown[] | undefined;
  const db = {
    query: async (text: string, values?: unknown[]) => {
      if (text.startsWith('update public.strategy_backtest_runs')) {
        return { rowCount: 1, rows: [] };
      }
      if (text.includes("where status = 'cancelled'")) {
        return {
          rowCount: 1,
          rows: [
            storedRunRow({
              status: 'cancelled',
              strategy_language: 'python',
              strategy_source: 'raise RuntimeError("must never execute or compile")',
              lowered_strategy_source: loweredSource,
              engine_version: PYTHON_BACKTEST_ENGINE_VERSION,
              target_count: 2,
              completed_count: 1,
              succeeded_count: 1,
              cancel_requested_at: cancelledAt,
              completed_at: cancelledAt,
            }),
          ],
        };
      }
      if (text.includes('select status, metrics from public.strategy_backtest_results')) {
        return { rowCount: 1, rows: [{ status: 'success', metrics: persisted }] };
      }
      if (text.includes('with finalized as')) {
        finalizationValues = values;
        return { rowCount: 1, rows: [] };
      }
      assert.fail(`Unexpected Python cancellation query: ${text}`);
    },
  } as unknown as Db;

  await finalizeExpiredCancelledRuns(db);
  const summary = JSON.parse(String(finalizationValues?.[4])) as Record<string, unknown>;
  assert.equal(summary.netProfit, 250);
  assert.equal(summary.capitalWeightedReturnPercent, 2.5);
});

test('invalid cancelled metadata is bounded and cannot starve later recovery rows', async () => {
  const secondRunId = '22222222-2222-4222-8222-222222222222';
  const finalizations: Array<{ id: unknown; error: unknown }> = [];
  const db = {
    query: async (text: string, values?: unknown[]) => {
      if (text.startsWith('update public.strategy_backtest_runs')) {
        return { rowCount: 2, rows: [] };
      }
      if (text.includes("where status = 'cancelled'")) {
        return {
          rowCount: 2,
          rows: [
            storedRunRow({
              status: 'cancelled',
              strategy_language: 'python',
              strategy_source: 'original Python is inert',
              lowered_strategy_source: 'not valid ProScript',
              engine_version: PYTHON_BACKTEST_ENGINE_VERSION,
              cancel_requested_at: new Date('2026-01-08T00:00:00.000Z'),
            }),
            storedRunRow({
              id: secondRunId,
              status: 'cancelled',
              cancel_requested_at: new Date('2026-01-08T00:00:01.000Z'),
            }),
          ],
        };
      }
      if (text.includes('select status, metrics from public.strategy_backtest_results')) {
        return { rowCount: 0, rows: [] };
      }
      if (text.includes('with finalized as')) {
        finalizations.push({ id: values?.[0], error: values?.[5] });
        return { rowCount: 1, rows: [] };
      }
      assert.fail(`Unexpected corrupt-cancellation query: ${text}`);
    },
  } as unknown as Db;

  await finalizeExpiredCancelledRuns(db);
  assert.equal(finalizations.length, 2);
  assert.equal(finalizations[0]?.id, resource().id);
  assert.match(String(finalizations[0]?.error), /invalid frozen strategy metadata/i);
  assert.equal(finalizations[1]?.id, secondRunId);
  assert.equal(finalizations[1]?.error, null);
});

test('failed runs strip internal sketches behind their terminal fence', async () => {
  let failureSql = '';
  let failureValues: unknown[] | undefined;
  const failureDb = {
    query: async (text: string, values?: unknown[]) => {
      failureSql = text;
      failureValues = values;
      return { rowCount: 1, rows: [] };
    },
  } as unknown as Db;
  const worker = new BacktestWorker(failureDb, {
    workerId: 'worker-failure-finalizer',
    dependencies: {
      cleanupExpiredRuns: async () => 0,
      finalizeExpiredCancellations: async () => {},
      claim: async () => claimed(),
      compile: () => {
        throw new Error('invalid strategy');
      },
    },
  });

  assert.equal(await worker.runOnce(), true);
  assert.match(failureSql, /with finalized as/);
  assert.match(
    failureSql,
    /where id = \$1 and status = 'running' and lease_owner = \$2\s+returning id/,
  );
  assert.match(
    failureSql,
    /set metrics = result\.metrics #- '\{tradeStatistics,returnQuantileSketch\}'/,
  );
  assert.match(failureSql, /from finalized/);
  assert.equal(failureValues?.[0], resource().id);
  assert.equal(failureValues?.[1], 'worker-failure-finalizer');
  assert.equal(failureValues?.[2], 'invalid strategy');
});
