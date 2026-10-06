import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { setImmediate as yieldToEventLoop, setTimeout as delay } from 'node:timers/promises';

import {
  STRATEGY_METRICS_SCHEMA_VERSION,
  compileProScript,
  mergeStrategyReturnQuantileSketches,
  readStrategyReturnQuantile,
  runCompiledProScript,
  type CompiledProScript,
  type StrategyCandle,
  type StrategyMetrics,
  type StrategyRunResult,
  type StrategyReturnQuantileSketch,
  type StrategySideStatistics,
  type StrategyTrade,
  type StrategyTradeExtreme,
  type StrategyTradeStatistics,
} from '../../../packages/proscript/src/index.ts';
import {
  createBacktestExportFromSource,
  createPostgresBacktestExportSource,
  type BacktestExportFormat,
  type BacktestExportResource,
} from './backtest-export.ts';
import { logHeldClientErrors, selectLatestCandles, selectRangeCandles, type Db } from './db.ts';
import { canonicalPeriodOpen, INTERVAL_MS, isInterval, type Interval } from './intervals.ts';
import {
  PYTHON_BACKTEST_ENGINE_VERSION,
  PythonRunnerUnavailableError,
  PythonStrategyValidationError,
  type PythonStrategyCompiler,
} from './python-runner.ts';
import type { BacktestUniverseCatalog, BacktestUniversePage } from './universe.ts';

export const BACKTEST_MAX_BARS = 100_000;
export const BACKTEST_MAX_SELECTED_SYMBOLS = 500;
export const BACKTEST_MAX_SOURCE_BYTES = 100_000;
export const BACKTEST_MAX_PAGE_SIZE = 250;
export const BACKTEST_FULL_MIN_COVERAGE = 0.9;
export const BACKTEST_ENGINE_VERSION = 'proscript-v2';
export const BACKTEST_SUMMARY_SCHEMA_VERSION = 2;
export const BACKTEST_DEFAULT_MAX_ACTIVE_SELECTED_RUNS = 8;
export const BACKTEST_DEFAULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
export const BACKTEST_DEFAULT_CLEANUP_INTERVAL_MS = 60 * 60 * 1_000;
const BACKTEST_LEGACY_ENGINE_VERSION = 'proscript-v1';
const PYTHON_BACKTEST_ENGINE_VERSIONS = new Set([PYTHON_BACKTEST_ENGINE_VERSION]);
const BACKTEST_SUPPORTED_ENGINE_VERSIONS = new Set([
  BACKTEST_LEGACY_ENGINE_VERSION,
  BACKTEST_ENGINE_VERSION,
  ...PYTHON_BACKTEST_ENGINE_VERSIONS,
]);
const PORTFOLIO_CAPITAL_ENGINE_VERSIONS = new Set([
  BACKTEST_ENGINE_VERSION,
  ...PYTHON_BACKTEST_ENGINE_VERSIONS,
]);

const SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.^-]{0,29}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HOURLY_AGGREGATED_INTERVALS = new Set<Interval>(['4h', '8h', '12h']);
const UTC_DAY_MS = INTERVAL_MS['1d'];
const TERMINAL_STATUSES = new Set<BacktestRunStatus>([
  'completed',
  'partial',
  'cancelled',
  'failed',
]);

export type BacktestScope = 'selected' | 'full';
export type BacktestStrategyLanguage = 'proscript' | 'python';
export type BacktestRunStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'partial'
  | 'cancelled'
  | 'failed';
export type BacktestStoredResultStatus = 'success' | 'error';
export type BacktestResultStatus = BacktestStoredResultStatus | 'queued';
export type ProfitFactorState = 'finite' | 'infinite' | 'undefined';

export interface SerializableStrategyMetrics extends Omit<StrategyMetrics, 'profitFactor'> {
  profitFactor: number | null;
  profitFactorState: ProfitFactorState;
}

export type PublicStrategyTradeStatistics = Omit<StrategyTradeStatistics, 'returnQuantileSketch'>;

export interface PublicSerializableStrategyMetrics
  extends Omit<SerializableStrategyMetrics, 'tradeStatistics'> {
  tradeStatistics: PublicStrategyTradeStatistics;
}

export interface BacktestTradeOutcome {
  netProfit: number;
  returnPercent: number | null;
}

export interface BacktestSidePerformance {
  netProfit: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRatePercent: number | null;
  averageReturnPercent: number | null;
  profitFactor: number | null;
  profitFactorState: ProfitFactorState;
}

export interface BacktestSummary {
  summarySchemaVersion: number;
  tradeStatisticsComplete: boolean;
  requested: number;
  succeeded: number;
  failed: number;
  profitable: number;
  capitalWeightedReturnPercent: number;
  medianReturnPercent: number;
  worstDrawdownPercent: number;
  netProfit: number | null;
  totalTrades: number;
  winningTrades: number | null;
  losingTrades: number | null;
  winRatePercent: number;
  profitFactor: number | null;
  profitFactorState: ProfitFactorState;
  averageWinner: BacktestTradeOutcome | null;
  averageLoser: BacktestTradeOutcome | null;
  largestWinner: BacktestTradeOutcome | null;
  largestLoser: BacktestTradeOutcome | null;
  averageTradeReturnPercent: number | null;
  medianTradeReturnPercent: number | null;
  medianTradeReturnEstimated: boolean | null;
  expectancy: number | null;
  averageRMultiple: number | null;
  rMultipleTrades: number | null;
  maxConsecutiveWins: number | null;
  maxConsecutiveLosses: number | null;
  averageHoldingBars: number | null;
  averageHoldingMilliseconds: number | null;
  longPerformance: BacktestSidePerformance | null;
  shortPerformance: BacktestSidePerformance | null;
}

export interface BacktestRunResource {
  id: string;
  scope: BacktestScope;
  status: BacktestRunStatus;
  strategyLanguage: BacktestStrategyLanguage;
  strategyHash: string;
  engineVersion: string;
  timeframe: Interval;
  requestedBars: number;
  startTime: number | null;
  endTime: number | null;
  asOf: number;
  universeVersion: string;
  progress: {
    total: number;
    completed: number;
    succeeded: number;
    failed: number;
  };
  summary: BacktestSummary | null;
  cancellationRequested: boolean;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface BacktestResultResource {
  ordinal: number;
  symbol: string;
  status: BacktestResultStatus;
  barsUsed: number;
  historyStart: number | null;
  historyEnd: number | null;
  metrics: PublicSerializableStrategyMetrics | null;
  error: string | null;
}

export interface BacktestResultsPage {
  runId: string;
  total: number;
  query: string;
  statusFilter: BacktestResultStatus | null;
  /** null = the run's own target order. */
  sort: BacktestResultSort | null;
  direction: BacktestSortDirection;
  offset: number;
  limit: number;
  nextOffset: number | null;
  results: BacktestResultResource[];
}

export interface BacktestTradeResource extends StrategyTrade {
  symbol: string;
  tradeOrdinal: number;
}

/**
 * Sortable trade columns → the SQL expression that orders them. Only keys of this
 * map ever reach the query, so no caller-supplied text is interpolated into SQL.
 *
 * `symbol` and `tradeOrdinal` are real columns; everything else lives in the
 * `trade` jsonb payload and is cast out of it. Payload sorts are the only reason
 * the paging subquery is allowed to read `trade.trade` at all — see
 * `getBacktestTrades`.
 */
export const BACKTEST_TRADE_SORTS = {
  symbol: 'trade.symbol',
  tradeOrdinal: 'trade.trade_ordinal',
  side: "trade.trade->>'side'",
  entryTime: "(trade.trade->>'entryTime')::double precision",
  exitTime: "(trade.trade->>'exitTime')::double precision",
  quantity: "(trade.trade->>'quantity')::double precision",
  entryPrice: "(trade.trade->>'entryPrice')::double precision",
  exitPrice: "(trade.trade->>'exitPrice')::double precision",
  totalCommission: "(trade.trade->>'totalCommission')::double precision",
  netPnl: "(trade.trade->>'netPnl')::double precision",
  exitReason: "trade.trade->>'exitReason'",
} as const satisfies Record<string, string>;

export type BacktestTradeSort = keyof typeof BACKTEST_TRADE_SORTS;
export type BacktestSortDirection = 'asc' | 'desc';

export const isBacktestTradeSort = (value: string): value is BacktestTradeSort =>
  Object.hasOwn(BACKTEST_TRADE_SORTS, value);

/**
 * Sortable per-symbol result columns → the SQL expression that orders them, in
 * the same shape as `BACKTEST_TRADE_SORTS`: only keys of this map reach the
 * query, so no caller-supplied text is interpolated into SQL.
 *
 * `profitFactor` cannot be a plain cast. `normalizeStrategyMetrics` stores
 * `profitFactor: null` whenever the factor is infinite and records that fact
 * only in `profitFactorState`, so casting the number alone would bury the best
 * symbols (all wins, zero gross loss) underneath every finite one. `'Infinity'`
 * is a valid float8 literal and sorts above them all; `'undefined'` (no trades)
 * stays null, because "no trades" is not "a profit factor of zero".
 */
export const BACKTEST_RESULT_SORTS = {
  ordinal: 'target.ordinal',
  symbol: 'target.symbol',
  barsUsed: 'result.bars_used',
  netProfit: "(result.metrics->>'netProfit')::double precision",
  netReturnPercent: "(result.metrics->>'netProfitPercent')::double precision",
  buyAndHoldReturnPercent: "(result.metrics->>'buyAndHoldReturnPercent')::double precision",
  maxDrawdownPercent: "(result.metrics->>'maxDrawdownPercent')::double precision",
  totalTrades: "(result.metrics->>'totalTrades')::double precision",
  winRatePercent: "(result.metrics->>'winRatePercent')::double precision",
  exposurePercent: "(result.metrics->>'exposurePercent')::double precision",
  profitFactor:
    "(case result.metrics->>'profitFactorState'" +
    " when 'infinite' then 'Infinity'::double precision" +
    " when 'undefined' then null" +
    " else (result.metrics->>'profitFactor')::double precision end)",
} as const satisfies Record<string, string>;

export type BacktestResultSort = keyof typeof BACKTEST_RESULT_SORTS;

export const isBacktestResultSort = (value: string): value is BacktestResultSort =>
  Object.hasOwn(BACKTEST_RESULT_SORTS, value);

export interface BacktestTradesPage {
  runId: string;
  total: number;
  query: string;
  /** null = the ledger's own order: run target order, then trade ordinal. */
  sort: BacktestTradeSort | null;
  direction: BacktestSortDirection;
  offset: number;
  limit: number;
  nextOffset: number | null;
  trades: BacktestTradeResource[];
}

export interface CreateBacktestInput {
  requestId?: string;
  scope: BacktestScope;
  strategyLanguage?: BacktestStrategyLanguage;
  symbols?: string[];
  universeVersion?: string;
  strategySource: string;
  timeframe: Interval;
  requestedBars: number;
  startTime?: number | null;
  /** Exclusive UTC midnight after the inclusive Through date. */
  endTime?: number | null;
  asOf: number;
  /** Whether the caller supplied asOf instead of accepting the server cutoff. */
  asOfProvided?: boolean;
}

interface BacktestRunRow {
  id: string;
  scope: BacktestScope;
  status: BacktestRunStatus;
  strategy_language?: BacktestStrategyLanguage;
  strategy_source: string;
  lowered_strategy_source: string | null;
  strategy_hash: string;
  engine_version: string;
  timeframe: Interval;
  requested_bars: number;
  start_time: number | null;
  end_before: number | null;
  as_of: number;
  universe_version: string;
  target_count: number;
  completed_count: number;
  succeeded_count: number;
  failed_count: number;
  summary: BacktestSummary | string | null;
  error: string | null;
  cancel_requested_at: Date | string | null;
  lease_owner: string | null;
  lease_expires_at: Date | string | null;
  created_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
}

export interface ClaimedBacktestRun extends BacktestRunResource {
  strategySource: string;
  loweredStrategySource: string | null;
}

export interface PendingBacktestTarget {
  ordinal: number;
  symbol: string;
}

interface StoredBacktestResult {
  status: BacktestStoredResultStatus;
  metrics: unknown | string | null;
}

export interface BacktestResultWrite {
  symbol: string;
  status: BacktestStoredResultStatus;
  barsUsed: number;
  historyStart: number | null;
  historyEnd: number | null;
  metrics: SerializableStrategyMetrics | null;
  trades: StrategyTrade[];
  error: string | null;
}

export class BacktestValidationError extends Error {}
export class BacktestNotFoundError extends Error {}
export class BacktestConflictError extends Error {}
export class BacktestCapacityError extends Error {}
export class BacktestDependencyError extends Error {}
export class BacktestStorageError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const asIsoString = (value: Date | string | null): string | null => {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
};

const parseJsonObject = <Value>(value: Value | string | null): Value | null => {
  if (value === null) return null;
  return typeof value === 'string' ? (JSON.parse(value) as Value) : value;
};

const rowStrategyLanguage = (row: BacktestRunRow): BacktestStrategyLanguage =>
  row.strategy_language === 'python' ? 'python' : 'proscript';

const frozenExecutionSource = (row: BacktestRunRow): string => {
  if (rowStrategyLanguage(row) !== 'python') return row.strategy_source;
  if (!row.lowered_strategy_source) {
    throw new Error('Python backtest is missing its frozen lowered strategy source.');
  }
  return row.lowered_strategy_source;
};

const finiteOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const nonnegativeIntegerOrNull = (value: unknown): number | null => {
  const finite = finiteOrNull(value);
  return finite === null ? null : Math.max(0, Math.floor(finite));
};

const profitFactorFromRecord = (
  record: Record<string, unknown>,
): { profitFactor: number | null; profitFactorState: ProfitFactorState } => {
  const profitFactor = finiteOrNull(record.profitFactor);
  const state = record.profitFactorState;
  if (state === 'infinite') return { profitFactor: null, profitFactorState: 'infinite' };
  if (state === 'undefined') return { profitFactor: null, profitFactorState: 'undefined' };
  return profitFactor === null
    ? { profitFactor: null, profitFactorState: 'undefined' }
    : { profitFactor, profitFactorState: 'finite' };
};

const normalizeStoredTradeOutcome = (value: unknown): BacktestTradeOutcome | null => {
  if (!isRecord(value)) return null;
  const netProfit = finiteOrNull(value.netProfit);
  if (netProfit === null) return null;
  return { netProfit, returnPercent: finiteOrNull(value.returnPercent) };
};

const normalizeStoredSidePerformance = (value: unknown): BacktestSidePerformance | null => {
  if (!isRecord(value)) return null;
  const netProfit = finiteOrNull(value.netProfit);
  const totalTrades = nonnegativeIntegerOrNull(value.totalTrades);
  const winningTrades = nonnegativeIntegerOrNull(value.winningTrades);
  const losingTrades = nonnegativeIntegerOrNull(value.losingTrades);
  if (
    netProfit === null ||
    totalTrades === null ||
    winningTrades === null ||
    losingTrades === null
  ) {
    return null;
  }
  return {
    netProfit,
    totalTrades,
    winningTrades,
    losingTrades,
    winRatePercent: finiteOrNull(value.winRatePercent),
    averageReturnPercent: finiteOrNull(value.averageReturnPercent),
    ...profitFactorFromRecord(value),
  };
};

const normalizeStoredBacktestSummary = (
  value: BacktestSummary | string | null,
): BacktestSummary | null => {
  const parsed = parseJsonObject<Record<string, unknown>>(
    value as Record<string, unknown> | string | null,
  );
  if (!isRecord(parsed)) return null;
  const summarySchemaVersion = nonnegativeIntegerOrNull(parsed.summarySchemaVersion) ?? 1;
  return {
    summarySchemaVersion,
    tradeStatisticsComplete:
      summarySchemaVersion >= BACKTEST_SUMMARY_SCHEMA_VERSION &&
      parsed.tradeStatisticsComplete === true,
    requested: nonnegativeIntegerOrNull(parsed.requested) ?? 0,
    succeeded: nonnegativeIntegerOrNull(parsed.succeeded) ?? 0,
    failed: nonnegativeIntegerOrNull(parsed.failed) ?? 0,
    profitable: nonnegativeIntegerOrNull(parsed.profitable) ?? 0,
    capitalWeightedReturnPercent: finiteOrNull(parsed.capitalWeightedReturnPercent) ?? 0,
    medianReturnPercent: finiteOrNull(parsed.medianReturnPercent) ?? 0,
    worstDrawdownPercent: finiteOrNull(parsed.worstDrawdownPercent) ?? 0,
    netProfit: finiteOrNull(parsed.netProfit),
    totalTrades: nonnegativeIntegerOrNull(parsed.totalTrades) ?? 0,
    winningTrades: nonnegativeIntegerOrNull(parsed.winningTrades),
    losingTrades: nonnegativeIntegerOrNull(parsed.losingTrades),
    winRatePercent: finiteOrNull(parsed.winRatePercent) ?? 0,
    ...profitFactorFromRecord(parsed),
    averageWinner: normalizeStoredTradeOutcome(parsed.averageWinner),
    averageLoser: normalizeStoredTradeOutcome(parsed.averageLoser),
    largestWinner: normalizeStoredTradeOutcome(parsed.largestWinner),
    largestLoser: normalizeStoredTradeOutcome(parsed.largestLoser),
    averageTradeReturnPercent: finiteOrNull(parsed.averageTradeReturnPercent),
    medianTradeReturnPercent: finiteOrNull(parsed.medianTradeReturnPercent),
    medianTradeReturnEstimated:
      typeof parsed.medianTradeReturnEstimated === 'boolean'
        ? parsed.medianTradeReturnEstimated
        : null,
    expectancy: finiteOrNull(parsed.expectancy),
    averageRMultiple: finiteOrNull(parsed.averageRMultiple),
    rMultipleTrades: nonnegativeIntegerOrNull(parsed.rMultipleTrades),
    maxConsecutiveWins: nonnegativeIntegerOrNull(parsed.maxConsecutiveWins),
    maxConsecutiveLosses: nonnegativeIntegerOrNull(parsed.maxConsecutiveLosses),
    averageHoldingBars: finiteOrNull(parsed.averageHoldingBars),
    averageHoldingMilliseconds: finiteOrNull(parsed.averageHoldingMilliseconds),
    longPerformance: normalizeStoredSidePerformance(parsed.longPerformance),
    shortPerformance: normalizeStoredSidePerformance(parsed.shortPerformance),
  };
};

const strategyMetricsForApi = (
  value: unknown | string | null,
): PublicSerializableStrategyMetrics | null => {
  const parsed = parseJsonObject<Record<string, unknown>>(
    value as Record<string, unknown> | string | null,
  );
  if (!isRecord(parsed)) return null;
  if (!isRecord(parsed.tradeStatistics)) {
    return parsed as unknown as PublicSerializableStrategyMetrics;
  }
  const publicTradeStatistics = { ...parsed.tradeStatistics };
  delete publicTradeStatistics.returnQuantileSketch;
  return {
    ...parsed,
    tradeStatistics: publicTradeStatistics,
  } as unknown as PublicSerializableStrategyMetrics;
};

const mapRun = (row: BacktestRunRow): BacktestRunResource => ({
  id: row.id,
  scope: row.scope,
  status: row.status,
  strategyLanguage: rowStrategyLanguage(row),
  strategyHash: row.strategy_hash,
  engineVersion: row.engine_version,
  timeframe: row.timeframe,
  requestedBars: row.requested_bars,
  startTime: row.start_time ?? null,
  endTime: row.end_before ?? null,
  asOf: row.as_of,
  universeVersion: row.universe_version,
  progress: {
    total: row.target_count,
    completed: row.completed_count,
    succeeded: row.succeeded_count,
    failed: row.failed_count,
  },
  summary: normalizeStoredBacktestSummary(row.summary),
  cancellationRequested: row.cancel_requested_at !== null,
  error: row.error,
  createdAt: asIsoString(row.created_at)!,
  startedAt: asIsoString(row.started_at),
  completedAt: asIsoString(row.completed_at),
});

type BacktestRequestRow = BacktestRunRow & { targets: string[] };

type BacktestQueryExecutor = Pick<Db, 'query'>;

const loadBacktestRequest = async (
  executor: BacktestQueryExecutor,
  id: string,
): Promise<BacktestRequestRow | null> => {
  const existing = await executor.query(
    `select run.*, array_agg(target.symbol order by target.ordinal) as targets
       from public.strategy_backtest_runs as run
       join public.strategy_backtest_targets as target on target.run_id = run.id
      where run.id = $1
      group by run.id`,
    [id],
  );
  return (existing.rows[0] as BacktestRequestRow | undefined) ?? null;
};

const sameFrozenRequest = (
  row: BacktestRequestRow,
  input: CreateBacktestInput,
  targets: readonly string[],
  strategyHash: string,
): boolean =>
  row.scope === input.scope &&
  rowStrategyLanguage(row) === (input.strategyLanguage ?? 'proscript') &&
  row.strategy_hash === strategyHash &&
  row.timeframe === input.timeframe &&
  row.requested_bars === input.requestedBars &&
  (row.start_time ?? null) === (input.startTime ?? null) &&
  (row.end_before ?? null) === (input.endTime ?? null) &&
  (input.asOfProvided === false || row.as_of === input.asOf) &&
  row.universe_version === input.universeVersion &&
  row.targets.length === targets.length &&
  row.targets.every((symbol, index) => symbol === targets[index]);

const matchesExistingRawRequest = (row: BacktestRequestRow, value: unknown): boolean => {
  if (!isRecord(value)) return false;
  if (value.scope !== row.scope) return false;
  if ((value.strategyLanguage ?? 'proscript') !== rowStrategyLanguage(row)) return false;
  if (value.strategySource !== row.strategy_source) return false;
  if (value.timeframe !== row.timeframe) return false;
  if (Number(value.requestedBars) !== row.requested_bars) return false;
  const rawStartTime = value.startTime === undefined ? null : value.startTime;
  const rawEndTime = value.endTime === undefined ? null : value.endTime;
  if (rawStartTime !== null && Number(rawStartTime) !== row.start_time) return false;
  if (rawStartTime === null && row.start_time !== null) return false;
  if (rawEndTime !== null && Number(rawEndTime) !== row.end_before) return false;
  if (rawEndTime === null && row.end_before !== null) return false;
  if (value.asOf !== undefined && Number(value.asOf) !== row.as_of) return false;
  if (
    row.scope === 'full'
      ? value.universeVersion !== row.universe_version
      : value.universeVersion !== undefined && value.universeVersion !== row.universe_version
  ) {
    return false;
  }
  if (row.scope === 'selected') {
    try {
      const symbols = normalizeSelectedSymbols(value.symbols);
      return (
        symbols.length === row.targets.length &&
        symbols.every((symbol, index) => symbol === row.targets[index])
      );
    } catch {
      return false;
    }
  }
  return true;
};

const resolveExistingBacktestRetry = async (
  db: Db,
  value: unknown,
): Promise<BacktestRunResource | null> => {
  if (!isRecord(value) || value.requestId === undefined) return null;
  const requestId = String(value.requestId).trim();
  if (!UUID_PATTERN.test(requestId)) return null;
  const existing = await loadBacktestRequest(db, requestId);
  if (!existing) return null;
  if (!matchesExistingRawRequest(existing, value)) {
    throw new BacktestConflictError('requestId was already used for a different backtest.');
  }
  return mapRun(existing);
};

const assertRunId = (id: string): void => {
  if (!UUID_PATTERN.test(id)) throw new BacktestNotFoundError('Backtest run not found.');
};

const normalizeSelectedSymbols = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    throw new BacktestValidationError('selected scope requires a symbols array.');
  }
  const seen = new Set<string>();
  const symbols: string[] = [];
  for (const rawSymbol of value) {
    const symbol = typeof rawSymbol === 'string' ? rawSymbol.trim().toUpperCase() : '';
    if (!SYMBOL_PATTERN.test(symbol)) {
      throw new BacktestValidationError(`Invalid selected symbol: ${String(rawSymbol)}.`);
    }
    if (!seen.has(symbol)) {
      seen.add(symbol);
      symbols.push(symbol);
    }
  }
  if (symbols.length === 0 || symbols.length > BACKTEST_MAX_SELECTED_SYMBOLS) {
    throw new BacktestValidationError(
      `selected scope requires 1 to ${BACKTEST_MAX_SELECTED_SYMBOLS} unique symbols.`,
    );
  }
  return symbols;
};

export const parseCreateBacktestInput = (
  value: unknown,
  universe: BacktestUniverseCatalog,
  now = Date.now(),
): { input: CreateBacktestInput; targets: string[] } => {
  if (!isRecord(value)) throw new BacktestValidationError('Request body must be an object.');
  const scope = value.scope;
  if (scope !== 'selected' && scope !== 'full') {
    throw new BacktestValidationError('scope must be "selected" or "full".');
  }
  const strategyLanguage = value.strategyLanguage ?? 'proscript';
  if (strategyLanguage !== 'proscript' && strategyLanguage !== 'python') {
    throw new BacktestValidationError('strategyLanguage must be "proscript" or "python".');
  }
  if (strategyLanguage === 'python' && scope !== 'selected') {
    throw new BacktestValidationError('Python beta strategies support selected symbols only.');
  }
  const strategySource = typeof value.strategySource === 'string' ? value.strategySource : '';
  const sourceBytes = Buffer.byteLength(strategySource, 'utf8');
  if (strategySource.trim().length === 0 || sourceBytes > BACKTEST_MAX_SOURCE_BYTES) {
    throw new BacktestValidationError(
      `strategySource must be nonempty and at most ${BACKTEST_MAX_SOURCE_BYTES} bytes.`,
    );
  }
  const timeframe = typeof value.timeframe === 'string' ? value.timeframe : '';
  if (!isInterval(timeframe)) throw new BacktestValidationError('Invalid timeframe.');
  const requestedBars = Number(value.requestedBars);
  if (!Number.isInteger(requestedBars) || requestedBars < 2 || requestedBars > BACKTEST_MAX_BARS) {
    throw new BacktestValidationError(
      `requestedBars must be an integer from 2 to ${BACKTEST_MAX_BARS}.`,
    );
  }
  const asOfProvided = value.asOf !== undefined;
  const asOf = asOfProvided ? Number(value.asOf) : now;
  if (!Number.isSafeInteger(asOf) || asOf <= 0) {
    throw new BacktestValidationError('asOf must be a positive epoch-millisecond integer.');
  }
  if (asOf > now) {
    throw new BacktestValidationError('asOf cannot be in the future.');
  }
  const hasStartTime = value.startTime !== undefined && value.startTime !== null;
  const hasEndTime = value.endTime !== undefined && value.endTime !== null;
  if (hasStartTime !== hasEndTime) {
    throw new BacktestValidationError('startTime and endTime must be provided together.');
  }
  let startTime: number | null = null;
  let endTime: number | null = null;
  if (hasStartTime && hasEndTime) {
    startTime = Number(value.startTime);
    endTime = Number(value.endTime);
    if (!Number.isSafeInteger(startTime) || startTime <= 0 || startTime % UTC_DAY_MS !== 0) {
      throw new BacktestValidationError(
        'startTime must be a positive UTC-midnight epoch-millisecond integer.',
      );
    }
    if (!Number.isSafeInteger(endTime) || endTime <= 0 || endTime % UTC_DAY_MS !== 0) {
      throw new BacktestValidationError(
        'endTime must be a positive UTC-midnight epoch-millisecond integer.',
      );
    }
    if (startTime >= endTime) {
      throw new BacktestValidationError('startTime must be earlier than endTime.');
    }
    if (startTime >= asOf) {
      throw new BacktestValidationError('startTime must be earlier than the frozen cutoff.');
    }
    const asOfDate = new Date(asOf);
    const nextUtcMidnight = Date.UTC(
      asOfDate.getUTCFullYear(),
      asOfDate.getUTCMonth(),
      asOfDate.getUTCDate() + 1,
    );
    if (endTime > nextUtcMidnight) {
      throw new BacktestValidationError(
        "endTime cannot extend beyond the frozen cutoff's UTC date.",
      );
    }
  }
  const requestId = value.requestId === undefined ? undefined : String(value.requestId).trim();
  if (requestId !== undefined && !UUID_PATTERN.test(requestId)) {
    throw new BacktestValidationError('requestId must be a UUID.');
  }

  let targets: string[];
  const universeVersion = universe.version;
  if (scope === 'full') {
    if (value.universeVersion !== universe.version) {
      throw new BacktestConflictError(
        `Universe version changed; refresh and retry with ${universe.version}.`,
      );
    }
    targets = universe.symbols.map((entry) => entry.symbol);
  } else {
    targets = normalizeSelectedSymbols(value.symbols);
    if (value.universeVersion !== undefined && value.universeVersion !== universe.version) {
      throw new BacktestConflictError(
        `Universe version changed; refresh and retry with ${universe.version}.`,
      );
    }
  }

  return {
    input: {
      requestId,
      scope,
      strategyLanguage,
      symbols: scope === 'selected' ? targets : undefined,
      universeVersion,
      strategySource,
      timeframe,
      requestedBars,
      startTime,
      endTime,
      asOf,
      asOfProvided,
    },
    targets,
  };
};

const insertBacktestRows = async (
  executor: BacktestQueryExecutor,
  id: string,
  input: CreateBacktestInput,
  targets: readonly string[],
  strategyHash: string,
  loweredStrategySource: string | null,
): Promise<BacktestRunRow> => {
  const result = await executor.query(
    `with inserted_run as (
       insert into public.strategy_backtest_runs
         (id, scope, strategy_source, strategy_hash, engine_version, timeframe,
          requested_bars, start_time, end_before, as_of, universe_version, target_count,
          strategy_language, lowered_strategy_source)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       returning *
     ), inserted_targets as (
       insert into public.strategy_backtest_targets (run_id, ordinal, symbol)
       select inserted_run.id, target.ordinality::int - 1, target.symbol
         from inserted_run
         cross join unnest($15::text[]) with ordinality as target(symbol, ordinality)
     )
     select * from inserted_run`,
    [
      id,
      input.scope,
      input.strategySource,
      strategyHash,
      input.strategyLanguage === 'python'
        ? PYTHON_BACKTEST_ENGINE_VERSION
        : BACKTEST_ENGINE_VERSION,
      input.timeframe,
      input.requestedBars,
      input.startTime ?? null,
      input.endTime ?? null,
      input.asOf,
      input.universeVersion,
      targets.length,
      input.strategyLanguage ?? 'proscript',
      loweredStrategySource,
      targets,
    ],
  );
  return result.rows[0] as BacktestRunRow;
};

export const createBacktestRun = async (
  db: Db,
  input: CreateBacktestInput,
  targets: readonly string[],
  maxActiveSelectedRuns = BACKTEST_DEFAULT_MAX_ACTIVE_SELECTED_RUNS,
  pythonCompiler?: PythonStrategyCompiler,
): Promise<BacktestRunResource> => {
  const strategyHash = createHash('sha256').update(input.strategySource).digest('hex');
  let loweredStrategySource: string | null = null;
  if (input.strategyLanguage === 'python') {
    if (!pythonCompiler) {
      throw new BacktestDependencyError('Python strategy validation is not configured.');
    }
    const active = await db.query(
      `select count(*)::int as count
         from public.strategy_backtest_runs
        where scope = 'selected' and status in ('queued', 'running')`,
    );
    const activeCount = Number((active.rows[0] as { count?: number } | undefined)?.count ?? 0);
    if (activeCount >= Math.max(1, Math.floor(maxActiveSelectedRuns))) {
      if (input.requestId) {
        const existing = await loadBacktestRequest(db, input.requestId);
        if (existing && sameFrozenRequest(existing, input, targets, strategyHash)) {
          return mapRun(existing);
        }
      }
      throw new BacktestCapacityError(
        'The selected-symbol backtest queue is full; retry after an active run finishes.',
      );
    }
    try {
      loweredStrategySource = (await pythonCompiler.compile(input.strategySource)).source;
    } catch (error) {
      if (error instanceof PythonRunnerUnavailableError) {
        throw new BacktestDependencyError(error.message);
      }
      if (error instanceof PythonStrategyValidationError) {
        throw new BacktestValidationError(`Invalid Python strategySource: ${error.message}`);
      }
      throw new BacktestDependencyError('Python strategy validation service is unavailable.');
    }
  } else {
    try {
      compileProScript(input.strategySource);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new BacktestValidationError(`Invalid strategySource: ${detail}`);
    }
  }
  const id = input.requestId ?? randomUUID();
  try {
    if (input.scope !== 'selected') {
      return mapRun(
        await insertBacktestRows(db, id, input, targets, strategyHash, loweredStrategySource),
      );
    }

    const client = await db.connect();
    const stopLoggingClientErrors = logHeldClientErrors(client);
    let transactionStarted = false;
    try {
      await client.query('begin');
      transactionStarted = true;
      // Serialize count+insert across service replicas. Keeping the lock and
      // count in separate statements gives READ COMMITTED a fresh snapshot
      // after any wait on the advisory lock.
      await client.query('select pg_advisory_xact_lock(74125, 1)');

      if (input.requestId) {
        const existing = await loadBacktestRequest(client, input.requestId);
        if (existing) {
          if (!sameFrozenRequest(existing, input, targets, strategyHash)) {
            throw new BacktestConflictError('requestId was already used for a different backtest.');
          }
          await client.query('commit');
          transactionStarted = false;
          return mapRun(existing);
        }
      }

      const active = await client.query(
        `select count(*)::int as count
           from public.strategy_backtest_runs
          where scope = 'selected' and status in ('queued', 'running')`,
      );
      const activeCount = Number((active.rows[0] as { count?: number } | undefined)?.count ?? 0);
      if (activeCount >= Math.max(1, Math.floor(maxActiveSelectedRuns))) {
        throw new BacktestCapacityError(
          'The selected-symbol backtest queue is full; retry after an active run finishes.',
        );
      }

      const row = await insertBacktestRows(
        client,
        id,
        input,
        targets,
        strategyHash,
        loweredStrategySource,
      );
      await client.query('commit');
      transactionStarted = false;
      return mapRun(row);
    } catch (error) {
      if (transactionStarted) await client.query('rollback').catch(() => {});
      throw error;
    } finally {
      stopLoggingClientErrors();
      client.release();
    }
  } catch (error) {
    const pgError = error as { code?: string; constraint?: string };
    // PostgreSQL can surface either the primary-key or active-full-run unique
    // constraint when identical full-run requests race. Resolve a supplied
    // idempotency key before classifying the admission conflict.
    if (input.requestId && pgError.code === '23505') {
      const row = await loadBacktestRequest(db, input.requestId);
      if (row && sameFrozenRequest(row, input, targets, strategyHash)) return mapRun(row);
      if (row) {
        throw new BacktestConflictError('requestId was already used for a different backtest.');
      }
    }
    if (
      pgError.code === '23505' &&
      pgError.constraint === 'strategy_backtest_one_active_full_idx'
    ) {
      throw new BacktestConflictError('Another full-universe backtest is already active.');
    }
    if (
      input.requestId &&
      pgError.code === '23505' &&
      pgError.constraint === 'strategy_backtest_runs_pkey'
    ) {
      throw new BacktestConflictError('requestId was already used for a different backtest.');
    }
    throw error;
  }
};

export const getBacktestRun = async (db: Db, id: string): Promise<BacktestRunResource> => {
  assertRunId(id);
  const result = await db.query(`select * from public.strategy_backtest_runs where id = $1`, [id]);
  const row = result.rows[0] as BacktestRunRow | undefined;
  if (!row) throw new BacktestNotFoundError('Backtest run not found.');
  return mapRun(row);
};

export const getBacktestResults = async (
  db: Db,
  id: string,
  offset: number,
  limit: number,
  query = '',
  status: BacktestResultStatus | null = null,
  sort: BacktestResultSort | null = null,
  direction: BacktestSortDirection = 'asc',
): Promise<BacktestResultsPage> => {
  assertRunId(id);
  await getBacktestRun(db, id);
  const normalizedQuery = query.trim().toUpperCase();
  // Target order is the tiebreak of every sort, not just the default one: without
  // a total order two symbols holding the same metric could land on both page 1
  // and page 2, or on neither.
  //
  // `nulls last` in *both* directions. A queued target has no result row at all
  // (this is a left join) and an error row is constrained to `metrics is null`,
  // so every metric expression yields SQL NULL for them. Unfinished and failed
  // symbols must sink whichever way the caller sorts, or `direction: 'asc'` on
  // maxDrawdownPercent returns a page of queued rows instead of the safest ones.
  const pageOrder = sort
    ? `${BACKTEST_RESULT_SORTS[sort]} ${direction} nulls last, target.ordinal asc`
    : 'target.ordinal asc';
  const [countResult, pageResult] = await Promise.all([
    db.query(
      `select count(*)::int as count
         from public.strategy_backtest_targets as target
         left join public.strategy_backtest_results as result
           on result.run_id = target.run_id and result.symbol = target.symbol
        where target.run_id = $1
          and ($2 = '' or position($2 in target.symbol) > 0)
          and (
            $3::text is null
            or ($3 = 'queued' and result.symbol is null)
            or result.status = $3
          )`,
      [id, normalizedQuery, status],
    ),
    db.query(
      `select target.ordinal, target.symbol, result.status, result.bars_used,
              result.history_start, result.history_end, result.metrics, result.error
         from public.strategy_backtest_targets as target
         left join public.strategy_backtest_results as result
           on result.run_id = target.run_id and result.symbol = target.symbol
        where target.run_id = $1
          and ($2 = '' or position($2 in target.symbol) > 0)
          and (
            $3::text is null
            or ($3 = 'queued' and result.symbol is null)
            or result.status = $3
          )
        order by ${pageOrder}
        offset $4 limit $5`,
      [id, normalizedQuery, status, offset, limit],
    ),
  ]);
  const total = Number((countResult.rows[0] as { count?: number } | undefined)?.count ?? 0);
  const results = pageResult.rows.map((rawRow) => {
    const row = rawRow as {
      ordinal: number;
      symbol: string;
      status: BacktestStoredResultStatus | null;
      bars_used: number | null;
      history_start: number | null;
      history_end: number | null;
      metrics: unknown | string | null;
      error: string | null;
    };
    return {
      ordinal: row.ordinal,
      symbol: row.symbol,
      status: row.status ?? 'queued',
      barsUsed: row.bars_used ?? 0,
      historyStart: row.history_start,
      historyEnd: row.history_end,
      metrics: strategyMetricsForApi(row.metrics),
      error: row.error,
    } satisfies BacktestResultResource;
  });
  return {
    runId: id,
    total,
    query: normalizedQuery,
    statusFilter: status,
    sort,
    direction,
    offset,
    limit,
    nextOffset: offset + results.length < total ? offset + results.length : null,
    results,
  };
};

const parseStoredStrategyTrade = (value: unknown | string): StrategyTrade => {
  const parsed = typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
  if (!isRecord(parsed)) {
    throw new BacktestStorageError('A stored backtest trade has an invalid payload.');
  }
  return parsed as unknown as StrategyTrade;
};

export const getBacktestTrades = async (
  db: Db,
  id: string,
  offset: number,
  limit: number,
  query = '',
  sort: BacktestTradeSort | null = null,
  direction: BacktestSortDirection = 'asc',
): Promise<BacktestTradesPage> => {
  assertRunId(id);
  await getBacktestRun(db, id);
  const normalizedQuery = query.trim().toUpperCase();
  // The run's own order is the tiebreak of every sort, not just the default one:
  // without a total order two trades holding the same net P&L could land on both
  // page 1 and page 2, or on neither.
  const runOrder = 'target.ordinal asc, trade.trade_ordinal asc';
  const pageOrder = sort
    ? `${BACKTEST_TRADE_SORTS[sort]} ${direction} nulls last, ${runOrder}`
    : runOrder;
  // The paging subquery reads only the primary-key columns unless a payload
  // column is what we are sorting by — the default page must not pay to
  // deserialize every trade in the run just to find the first hundred.
  const pageRank = sort ? `, row_number() over (order by ${pageOrder}) as sort_rank` : '';
  const outerOrder = sort
    ? 'page.sort_rank asc'
    : 'page.target_ordinal asc, page.trade_ordinal asc';
  const pageResult = await db.query(
    `select total.count, page.symbol, page.trade_ordinal, payload.trade
       from (
         select count(*)::int as count
           from public.strategy_backtest_trades as trade
          where trade.run_id = $1
            and ($2 = '' or position($2 in trade.symbol) > 0)
       ) as total
       left join lateral (
         select target.ordinal as target_ordinal,
                trade.symbol,
                trade.trade_ordinal${pageRank}
           from public.strategy_backtest_trades as trade
           join public.strategy_backtest_targets as target
             on target.run_id = trade.run_id and target.symbol = trade.symbol
          where trade.run_id = $1
            and ($2 = '' or position($2 in trade.symbol) > 0)
          order by ${pageOrder}
          offset $3 limit $4
       ) as page on true
       left join public.strategy_backtest_trades as payload
         on payload.run_id = $1
        and payload.symbol = page.symbol
        and payload.trade_ordinal = page.trade_ordinal
      order by ${outerOrder}`,
    [id, normalizedQuery, offset, limit],
  );
  const total = Number((pageResult.rows[0] as { count?: number } | undefined)?.count ?? 0);
  const trades = pageResult.rows.flatMap((rawRow) => {
    const row = rawRow as {
      symbol?: string | null;
      trade_ordinal?: number | null;
      trade?: unknown | string;
    };
    if (typeof row.symbol !== 'string' || typeof row.trade_ordinal !== 'number') return [];
    return [
      {
        ...parseStoredStrategyTrade(row.trade),
        symbol: row.symbol,
        tradeOrdinal: row.trade_ordinal,
      } satisfies BacktestTradeResource,
    ];
  });
  return {
    runId: id,
    total,
    query: normalizedQuery,
    sort,
    direction,
    offset,
    limit,
    nextOffset: offset + trades.length < total ? offset + trades.length : null,
    trades,
  };
};

export const cancelBacktestRun = async (db: Db, id: string): Promise<BacktestRunResource> => {
  assertRunId(id);
  const result = await db.query(
    `update public.strategy_backtest_runs
        set cancel_requested_at = coalesce(cancel_requested_at, now()),
            status = case when status = 'queued' then 'cancelled' else status end,
            completed_at = case when status = 'queued' then now() else completed_at end,
            updated_at = now()
      where id = $1
        and (
          status in ('queued', 'running')
          or (status = 'cancelled' and cancel_requested_at is not null and summary is null)
        )
      returning *`,
    [id],
  );
  const row = result.rows[0] as BacktestRunRow | undefined;
  if (!row) return getBacktestRun(db, id);
  if (row.status !== 'cancelled') return mapRun(row);
  await finalizeCancelledBacktestRun(db, row);
  return getBacktestRun(db, id);
};

export interface BacktestApi {
  universe(query: string, offset: number, limit: number): BacktestUniversePage;
  create(value: unknown): Promise<BacktestRunResource>;
  get(id: string): Promise<BacktestRunResource>;
  results(
    id: string,
    offset: number,
    limit: number,
    query?: string,
    status?: BacktestResultStatus | null,
    sort?: BacktestResultSort | null,
    direction?: BacktestSortDirection,
  ): Promise<BacktestResultsPage>;
  trades(
    id: string,
    offset: number,
    limit: number,
    query?: string,
    sort?: BacktestTradeSort | null,
    direction?: BacktestSortDirection,
  ): Promise<BacktestTradesPage>;
  exportReport(
    id: string,
    format: BacktestExportFormat,
    signal: AbortSignal,
  ): Promise<BacktestExportResource>;
  validateExport(id: string, signal: AbortSignal): Promise<void>;
  cancel(id: string): Promise<BacktestRunResource>;
  pythonReady(): Promise<boolean | null>;
}

export interface BacktestApiOptions {
  maxActiveSelectedRuns?: number;
  pythonCompiler?: PythonStrategyCompiler;
}

const getExportableBacktestRun = async (
  db: Db,
  id: string,
  signal: AbortSignal,
): Promise<BacktestRunResource> => {
  signal.throwIfAborted();
  const run = await getBacktestRun(db, id);
  signal.throwIfAborted();
  if (!isTerminalBacktestStatus(run.status)) {
    throw new BacktestConflictError('Backtest report is still running.');
  }
  if (run.progress.completed === 0) {
    throw new BacktestConflictError('Backtest report has no processed results to export.');
  }
  return run;
};

export const createBacktestApi = (
  db: Db,
  universe: BacktestUniverseCatalog,
  options: BacktestApiOptions = {},
): BacktestApi => ({
  universe: (query, offset, limit) => universe.search(query, offset, limit),
  pythonReady: async (): Promise<boolean | null> => {
    if (!options.pythonCompiler) return null;
    if (!options.pythonCompiler.health) return false;
    try {
      return await options.pythonCompiler.health();
    } catch {
      return false;
    }
  },
  create: async (value): Promise<BacktestRunResource> => {
    const existing = await resolveExistingBacktestRetry(db, value);
    if (existing) return existing;
    const { input, targets } = parseCreateBacktestInput(value, universe);
    return createBacktestRun(
      db,
      input,
      targets,
      options.maxActiveSelectedRuns ?? BACKTEST_DEFAULT_MAX_ACTIVE_SELECTED_RUNS,
      options.pythonCompiler,
    );
  },
  get: (id) => getBacktestRun(db, id),
  results: (id, offset, limit, query, status, sort, direction) =>
    getBacktestResults(db, id, offset, limit, query, status, sort, direction),
  trades: (id, offset, limit, query, sort, direction) =>
    getBacktestTrades(db, id, offset, limit, query, sort, direction),
  exportReport: async (id, format, signal): Promise<BacktestExportResource> => {
    const run = await getExportableBacktestRun(db, id, signal);
    return createBacktestExportFromSource(
      run,
      format,
      createPostgresBacktestExportSource(db, id),
      signal,
    );
  },
  validateExport: async (id, signal): Promise<void> => {
    await getExportableBacktestRun(db, id, signal);
  },
  cancel: (id) => cancelBacktestRun(db, id),
});

export const claimBacktestRun = async (
  db: Db,
  workerId: string,
  leaseMs: number,
): Promise<ClaimedBacktestRun | null> => {
  const result = await db.query(
    `with candidate as (
       select id
         from public.strategy_backtest_runs
        where cancel_requested_at is null
          and (
            status = 'queued'
            or (
              status = 'running'
              and coalesce(lease_expires_at, '-infinity'::timestamptz) < now()
            )
          )
        order by case when status = 'running' then 0 else 1 end, created_at, id
        for update skip locked
        limit 1
     )
     update public.strategy_backtest_runs as run
        set status = 'running',
            lease_owner = $1,
            lease_expires_at = now() + $2::double precision * interval '1 millisecond',
            started_at = coalesce(started_at, now()),
            updated_at = now()
       from candidate
      where run.id = candidate.id
      returning run.*`,
    [workerId, leaseMs],
  );
  const row = result.rows[0] as BacktestRunRow | undefined;
  return row
    ? {
        ...mapRun(row),
        strategySource: row.strategy_source,
        loweredStrategySource: row.lowered_strategy_source ?? null,
      }
    : null;
};

export const finalizeExpiredCancelledRuns = async (db: Db): Promise<void> => {
  await db.query(
    `update public.strategy_backtest_runs
        set status = 'cancelled',
            completed_at = coalesce(completed_at, now()),
            lease_owner = null,
            lease_expires_at = null,
            updated_at = now()
      where cancel_requested_at is not null
        and (
          status = 'queued'
          or (
            status = 'running'
            and coalesce(lease_expires_at, '-infinity'::timestamptz) < now()
          )
        )`,
  );
  const pending = await db.query(
    `select *
       from public.strategy_backtest_runs
      where status = 'cancelled'
        and cancel_requested_at is not null
        and summary is null
      order by completed_at, id`,
  );
  for (const row of pending.rows as BacktestRunRow[]) {
    await finalizeCancelledBacktestRun(db, row);
  }
};

export const deleteExpiredBacktestRuns = async (
  db: Db,
  retentionMs: number,
  batchSize = 100,
): Promise<number> => {
  const result = await db.query(
    `with expired as (
       select id
         from public.strategy_backtest_runs
        where status in ('completed', 'partial', 'cancelled', 'failed')
          and completed_at is not null
          and completed_at < now() - $1::bigint * interval '1 millisecond'
        order by completed_at asc, id
        for update skip locked
        limit $2
     )
     delete from public.strategy_backtest_runs as run
      using expired
      where run.id = expired.id
      returning run.id`,
    [Math.max(1, Math.floor(retentionMs)), Math.max(1, Math.floor(batchSize))],
  );
  return result.rowCount ?? 0;
};

export const renewBacktestLease = async (
  db: Db,
  id: string,
  workerId: string,
  leaseMs: number,
): Promise<{ cancellationRequested: boolean } | null> => {
  const result = await db.query(
    `update public.strategy_backtest_runs
        set lease_expires_at = now() + $3::double precision * interval '1 millisecond',
            updated_at = now()
      where id = $1 and status = 'running' and lease_owner = $2
      returning cancel_requested_at`,
    [id, workerId, leaseMs],
  );
  const row = result.rows[0] as { cancel_requested_at: Date | string | null } | undefined;
  return row ? { cancellationRequested: row.cancel_requested_at !== null } : null;
};

const listPendingBacktestTargets = async (db: Db, id: string): Promise<PendingBacktestTarget[]> => {
  const result = await db.query(
    `select target.ordinal, target.symbol
       from public.strategy_backtest_targets as target
       left join public.strategy_backtest_results as result
         on result.run_id = target.run_id and result.symbol = target.symbol
      where target.run_id = $1 and result.symbol is null
      order by target.ordinal asc`,
    [id],
  );
  return result.rows as PendingBacktestTarget[];
};

export const recordBacktestResult = async (
  db: Db,
  id: string,
  workerId: string,
  leaseMs: number,
  write: BacktestResultWrite,
): Promise<boolean> => {
  const result = await db.query(
    `with owned as materialized (
       select id
         from public.strategy_backtest_runs
        where id = $1 and status = 'running' and lease_owner = $2
        for update
     ), inserted as (
       insert into public.strategy_backtest_results
         (run_id, symbol, status, bars_used, history_start, history_end, metrics, error)
       select owned.id, $3, $4, $5, $6, $7, $8::jsonb, $10
         from owned
       on conflict (run_id, symbol) do nothing
       returning run_id, symbol, status
     ), inserted_trades as (
       insert into public.strategy_backtest_trades (run_id, symbol, trade_ordinal, trade)
       select inserted.run_id, inserted.symbol, trade.ordinality::integer - 1, trade.value
         from inserted
         cross join lateral jsonb_array_elements($9::jsonb)
           with ordinality as trade(value, ordinality)
        where inserted.status = 'success'
       returning 1
     )
     update public.strategy_backtest_runs
        set completed_count = completed_count + (select count(*) from inserted),
            succeeded_count = succeeded_count +
              (select count(*) from inserted where status = 'success'),
            failed_count = failed_count +
              (select count(*) from inserted where status = 'error'),
            lease_expires_at = now() + $11::double precision * interval '1 millisecond',
            updated_at = now()
      where id in (select id from owned)
        and status = 'running' and lease_owner = $2
      returning id`,
    [
      id,
      workerId,
      write.symbol,
      write.status,
      write.barsUsed,
      write.historyStart,
      write.historyEnd,
      write.metrics === null ? null : JSON.stringify(write.metrics),
      JSON.stringify(write.trades),
      write.error,
      leaseMs,
    ],
  );
  return result.rowCount !== null && result.rowCount > 0;
};

const loadStoredBacktestResults = async (db: Db, id: string): Promise<StoredBacktestResult[]> => {
  const result = await db.query(
    `select status, metrics from public.strategy_backtest_results where run_id = $1 order by symbol`,
    [id],
  );
  return result.rows as StoredBacktestResult[];
};

const normalizedFinite = (value: number): number => (Number.isFinite(value) ? value : 0);

const normalizedCount = (value: number): number => Math.max(0, Math.floor(normalizedFinite(value)));

const normalizeTradeExtreme = (value: StrategyTradeExtreme | null): StrategyTradeExtreme | null =>
  value && Number.isFinite(value.netProfit) && Number.isFinite(value.returnPercent)
    ? { netProfit: value.netProfit, returnPercent: value.returnPercent }
    : null;

const normalizeReturnQuantileSketch = (
  sketch: StrategyReturnQuantileSketch,
): StrategyReturnQuantileSketch => {
  const centroids = (Array.isArray(sketch.centroids) ? sketch.centroids : []).flatMap(
    (centroid): [number, number][] =>
      Array.isArray(centroid) &&
      Number.isFinite(centroid[0]) &&
      Number.isFinite(centroid[1]) &&
      centroid[1] > 0
        ? [[centroid[0], centroid[1]]]
        : [],
  );
  const count = Math.max(0, Math.round(centroids.reduce((sum, [, weight]) => sum + weight, 0)));
  return {
    count,
    estimated:
      sketch.estimated === true ||
      centroids.length !== sketch.centroids.length ||
      !Number.isFinite(sketch.count) ||
      Math.round(sketch.count) !== count,
    centroids,
  };
};

const normalizeSideStatistics = (side: StrategySideStatistics): StrategySideStatistics => ({
  totalTrades: normalizedCount(side.totalTrades),
  winningTrades: normalizedCount(side.winningTrades),
  losingTrades: normalizedCount(side.losingTrades),
  netProfit: normalizedFinite(side.netProfit),
  grossProfit: Math.max(0, normalizedFinite(side.grossProfit)),
  grossLoss: Math.max(0, normalizedFinite(side.grossLoss)),
  returnPercentSum: normalizedFinite(side.returnPercentSum),
});

const normalizeTradeStatistics = (
  statistics: StrategyTradeStatistics,
): StrategyTradeStatistics => ({
  returnPercentSum: normalizedFinite(statistics.returnPercentSum),
  winningReturnPercentSum: normalizedFinite(statistics.winningReturnPercentSum),
  losingReturnPercentSum: normalizedFinite(statistics.losingReturnPercentSum),
  largestWinner: normalizeTradeExtreme(statistics.largestWinner),
  largestLoser: normalizeTradeExtreme(statistics.largestLoser),
  returnQuantileSketch: normalizeReturnQuantileSketch(statistics.returnQuantileSketch),
  rMultipleSum: normalizedFinite(statistics.rMultipleSum),
  rMultipleTrades: normalizedCount(statistics.rMultipleTrades),
  maxConsecutiveWins: normalizedCount(statistics.maxConsecutiveWins),
  maxConsecutiveLosses: normalizedCount(statistics.maxConsecutiveLosses),
  holdingBarsSum: Math.max(0, normalizedFinite(statistics.holdingBarsSum)),
  holdingMillisecondsSum: Math.max(0, normalizedFinite(statistics.holdingMillisecondsSum)),
  long: normalizeSideStatistics(statistics.long),
  short: normalizeSideStatistics(statistics.short),
});

export const normalizeStrategyMetrics = (
  metrics: StrategyMetrics,
): SerializableStrategyMetrics => ({
  metricsSchemaVersion: STRATEGY_METRICS_SCHEMA_VERSION,
  initialCapital: normalizedFinite(metrics.initialCapital),
  finalEquity: normalizedFinite(metrics.finalEquity),
  netProfit: normalizedFinite(metrics.netProfit),
  netProfitPercent: normalizedFinite(metrics.netProfitPercent),
  maxDrawdown: normalizedFinite(metrics.maxDrawdown),
  maxDrawdownPercent: normalizedFinite(metrics.maxDrawdownPercent),
  totalCommission: normalizedFinite(metrics.totalCommission),
  totalTrades: normalizedCount(metrics.totalTrades),
  winningTrades: normalizedCount(metrics.winningTrades),
  losingTrades: normalizedCount(metrics.losingTrades),
  winRatePercent: normalizedFinite(metrics.winRatePercent),
  grossProfit: Math.max(0, normalizedFinite(metrics.grossProfit)),
  grossLoss: Math.max(0, normalizedFinite(metrics.grossLoss)),
  profitFactor:
    metrics.profitFactor !== null && Number.isFinite(metrics.profitFactor)
      ? metrics.profitFactor
      : null,
  profitFactorState:
    metrics.profitFactor === null
      ? 'undefined'
      : Number.isFinite(metrics.profitFactor)
        ? 'finite'
        : 'infinite',
  buyAndHoldReturn: normalizedFinite(metrics.buyAndHoldReturn),
  buyAndHoldReturnPercent: normalizedFinite(metrics.buyAndHoldReturnPercent),
  exposurePercent: normalizedFinite(metrics.exposurePercent),
  tradeStatistics: normalizeTradeStatistics(metrics.tradeStatistics),
});

interface StoredMetricView {
  initialCapital: number;
  netProfit: number;
  netProfitPercent: number;
  maxDrawdownPercent: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  grossProfit: number;
  grossLoss: number;
  tradeStatistics: StrategyTradeStatistics | null;
}

const isFiniteRecordNumber = (record: Record<string, unknown>, name: string): boolean =>
  typeof record[name] === 'number' && Number.isFinite(record[name]);

const isNonnegativeRecordInteger = (record: Record<string, unknown>, name: string): boolean =>
  isFiniteRecordNumber(record, name) && Number.isInteger(record[name]) && Number(record[name]) >= 0;

const isStoredTradeExtreme = (value: unknown): value is StrategyTradeExtreme =>
  isRecord(value) &&
  isFiniteRecordNumber(value, 'netProfit') &&
  isFiniteRecordNumber(value, 'returnPercent');

const approximatelyEqual = (left: number, right: number): boolean =>
  Math.abs(left - right) <= 1e-9 * Math.max(1, Math.abs(left), Math.abs(right));

const isStoredReturnQuantileSketch = (value: unknown): value is StrategyReturnQuantileSketch =>
  isRecord(value) &&
  isNonnegativeRecordInteger(value, 'count') &&
  typeof value.estimated === 'boolean' &&
  Array.isArray(value.centroids) &&
  value.centroids.every(
    (centroid) =>
      Array.isArray(centroid) &&
      centroid.length === 2 &&
      typeof centroid[0] === 'number' &&
      Number.isFinite(centroid[0]) &&
      typeof centroid[1] === 'number' &&
      Number.isFinite(centroid[1]) &&
      centroid[1] > 0,
  ) &&
  approximatelyEqual(
    value.centroids.reduce((sum, centroid) => sum + Number(centroid[1]), 0),
    Number(value.count),
  );

const isStoredSideStatistics = (value: unknown): value is StrategySideStatistics =>
  isRecord(value) &&
  ['totalTrades', 'winningTrades', 'losingTrades'].every((name) =>
    isNonnegativeRecordInteger(value, name),
  ) &&
  ['netProfit', 'grossProfit', 'grossLoss', 'returnPercentSum'].every((name) =>
    isFiniteRecordNumber(value, name),
  ) &&
  Number(value.grossProfit) >= 0 &&
  Number(value.grossLoss) >= 0 &&
  Number(value.winningTrades) + Number(value.losingTrades) <= Number(value.totalTrades);

const readStoredTradeStatistics = (
  metrics: Record<string, unknown>,
): StrategyTradeStatistics | null => {
  if (metrics.metricsSchemaVersion !== STRATEGY_METRICS_SCHEMA_VERSION) return null;
  const value = metrics.tradeStatistics;
  if (!isRecord(value)) return null;
  if (
    ![
      'returnPercentSum',
      'winningReturnPercentSum',
      'losingReturnPercentSum',
      'rMultipleSum',
      'holdingBarsSum',
      'holdingMillisecondsSum',
    ].every((name) => isFiniteRecordNumber(value, name)) ||
    !['rMultipleTrades', 'maxConsecutiveWins', 'maxConsecutiveLosses'].every((name) =>
      isNonnegativeRecordInteger(value, name),
    ) ||
    (value.largestWinner !== null && !isStoredTradeExtreme(value.largestWinner)) ||
    (value.largestLoser !== null && !isStoredTradeExtreme(value.largestLoser)) ||
    !isStoredReturnQuantileSketch(value.returnQuantileSketch) ||
    !isStoredSideStatistics(value.long) ||
    !isStoredSideStatistics(value.short)
  ) {
    return null;
  }
  const statistics = value as unknown as StrategyTradeStatistics;
  const sides = [statistics.long, statistics.short];
  if (
    sides.reduce((sum, side) => sum + side.totalTrades, 0) !== Number(metrics.totalTrades) ||
    sides.reduce((sum, side) => sum + side.winningTrades, 0) !== Number(metrics.winningTrades) ||
    sides.reduce((sum, side) => sum + side.losingTrades, 0) !== Number(metrics.losingTrades) ||
    statistics.returnQuantileSketch.count !== Number(metrics.totalTrades) ||
    !approximatelyEqual(
      sides.reduce((sum, side) => sum + side.netProfit, 0),
      Number(metrics.netProfit),
    ) ||
    !approximatelyEqual(
      sides.reduce((sum, side) => sum + side.grossProfit, 0),
      Number(metrics.grossProfit),
    ) ||
    !approximatelyEqual(
      sides.reduce((sum, side) => sum + side.grossLoss, 0),
      Number(metrics.grossLoss),
    ) ||
    !approximatelyEqual(
      sides.reduce((sum, side) => sum + side.returnPercentSum, 0),
      statistics.returnPercentSum,
    )
  ) {
    return null;
  }
  return normalizeTradeStatistics(statistics);
};

const readStoredMetric = (value: unknown | string | null): StoredMetricView | null => {
  const parsed = parseJsonObject<Record<string, unknown>>(
    value as Record<string, unknown> | string | null,
  );
  if (!isRecord(parsed)) return null;
  const numericFields = [
    'initialCapital',
    'netProfit',
    'netProfitPercent',
    'maxDrawdownPercent',
    'grossProfit',
    'grossLoss',
  ];
  const countFields = ['totalTrades', 'winningTrades', 'losingTrades'];
  if (
    !numericFields.every((name) => isFiniteRecordNumber(parsed, name)) ||
    !countFields.every((name) => isNonnegativeRecordInteger(parsed, name))
  ) {
    return null;
  }
  return {
    initialCapital: Number(parsed.initialCapital),
    netProfit: Number(parsed.netProfit),
    netProfitPercent: Number(parsed.netProfitPercent),
    maxDrawdownPercent: Number(parsed.maxDrawdownPercent),
    totalTrades: Number(parsed.totalTrades),
    winningTrades: Number(parsed.winningTrades),
    losingTrades: Number(parsed.losingTrades),
    grossProfit: Math.max(0, Number(parsed.grossProfit)),
    grossLoss: Math.max(0, Number(parsed.grossLoss)),
    tradeStatistics: readStoredTradeStatistics(parsed),
  };
};

const median = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
};

const profitFactorFromTotals = (
  grossProfit: number,
  grossLoss: number,
): { profitFactor: number | null; profitFactorState: ProfitFactorState } =>
  grossLoss > 0
    ? { profitFactor: grossProfit / grossLoss, profitFactorState: 'finite' }
    : grossProfit > 0
      ? { profitFactor: null, profitFactorState: 'infinite' }
      : { profitFactor: null, profitFactorState: 'undefined' };

const summarizeSidePerformance = (
  sides: readonly StrategySideStatistics[],
): BacktestSidePerformance => {
  const totalTrades = sides.reduce((sum, side) => sum + side.totalTrades, 0);
  const winningTrades = sides.reduce((sum, side) => sum + side.winningTrades, 0);
  const losingTrades = sides.reduce((sum, side) => sum + side.losingTrades, 0);
  const netProfit = sides.reduce((sum, side) => sum + side.netProfit, 0);
  const grossProfit = sides.reduce((sum, side) => sum + side.grossProfit, 0);
  const grossLoss = sides.reduce((sum, side) => sum + side.grossLoss, 0);
  const returnPercentSum = sides.reduce((sum, side) => sum + side.returnPercentSum, 0);
  return {
    netProfit,
    totalTrades,
    winningTrades,
    losingTrades,
    winRatePercent: totalTrades > 0 ? (winningTrades / totalTrades) * 100 : null,
    averageReturnPercent: totalTrades > 0 ? returnPercentSum / totalTrades : null,
    ...profitFactorFromTotals(grossProfit, grossLoss),
  };
};

export const summarizeBacktestResults = (
  requested: number,
  stored: readonly StoredBacktestResult[],
  portfolioInitialCapital?: number,
): BacktestSummary => {
  const successful = stored.filter((row) => row.status === 'success');
  const metrics = successful.flatMap((row) => {
    const parsed = readStoredMetric(row.metrics);
    return parsed ? [parsed] : [];
  });
  const failed = stored.filter((row) => row.status === 'error').length;
  const successfulInitialCapital = metrics.reduce((sum, entry) => sum + entry.initialCapital, 0);
  const initialCapital =
    portfolioInitialCapital !== undefined &&
    Number.isFinite(portfolioInitialCapital) &&
    portfolioInitialCapital > 0
      ? portfolioInitialCapital
      : successfulInitialCapital;
  const netProfit = metrics.reduce((sum, entry) => sum + entry.netProfit, 0);
  const totalTrades = metrics.reduce((sum, entry) => sum + entry.totalTrades, 0);
  const winningTrades = metrics.reduce((sum, entry) => sum + entry.winningTrades, 0);
  const losingTrades = metrics.reduce((sum, entry) => sum + entry.losingTrades, 0);
  const grossProfit = metrics.reduce((sum, entry) => sum + entry.grossProfit, 0);
  const grossLoss = metrics.reduce((sum, entry) => sum + entry.grossLoss, 0);
  const tradeStatisticsComplete =
    successful.length > 0 &&
    metrics.length === successful.length &&
    metrics.every((entry) => entry.tradeStatistics !== null);
  const tradeStatistics = tradeStatisticsComplete
    ? metrics.map((entry) => entry.tradeStatistics!)
    : null;
  const returnQuantileSketch = tradeStatistics
    ? mergeStrategyReturnQuantileSketches(
        tradeStatistics.map((entry) => entry.returnQuantileSketch),
      )
    : null;
  const medianTradeReturnPercent = returnQuantileSketch
    ? readStrategyReturnQuantile(returnQuantileSketch, 0.5)
    : null;
  const rMultipleTrades = tradeStatistics
    ? tradeStatistics.reduce((sum, entry) => sum + entry.rMultipleTrades, 0)
    : null;
  const rMultipleSum = tradeStatistics
    ? tradeStatistics.reduce((sum, entry) => sum + entry.rMultipleSum, 0)
    : 0;
  const largestWinner = tradeStatistics
    ? tradeStatistics.reduce<StrategyTradeExtreme | null>(
        (largest, entry) =>
          entry.largestWinner &&
          (largest === null || entry.largestWinner.netProfit > largest.netProfit)
            ? entry.largestWinner
            : largest,
        null,
      )
    : null;
  const largestLoser = tradeStatistics
    ? tradeStatistics.reduce<StrategyTradeExtreme | null>(
        (largest, entry) =>
          entry.largestLoser &&
          (largest === null || entry.largestLoser.netProfit < largest.netProfit)
            ? entry.largestLoser
            : largest,
        null,
      )
    : null;
  const winningReturnPercentSum = tradeStatistics
    ? tradeStatistics.reduce((sum, entry) => sum + entry.winningReturnPercentSum, 0)
    : null;
  const losingReturnPercentSum = tradeStatistics
    ? tradeStatistics.reduce((sum, entry) => sum + entry.losingReturnPercentSum, 0)
    : null;
  const returnPercentSum = tradeStatistics
    ? tradeStatistics.reduce((sum, entry) => sum + entry.returnPercentSum, 0)
    : null;
  const holdingBarsSum = tradeStatistics
    ? tradeStatistics.reduce((sum, entry) => sum + entry.holdingBarsSum, 0)
    : null;
  const holdingMillisecondsSum = tradeStatistics
    ? tradeStatistics.reduce((sum, entry) => sum + entry.holdingMillisecondsSum, 0)
    : null;

  return {
    summarySchemaVersion: BACKTEST_SUMMARY_SCHEMA_VERSION,
    tradeStatisticsComplete,
    requested,
    succeeded: metrics.length,
    failed,
    profitable: metrics.filter((entry) => entry.netProfit > 0).length,
    capitalWeightedReturnPercent: initialCapital > 0 ? (netProfit / initialCapital) * 100 : 0,
    medianReturnPercent: median(metrics.map((entry) => entry.netProfitPercent)),
    worstDrawdownPercent: metrics.reduce(
      (worst, entry) => Math.max(worst, entry.maxDrawdownPercent),
      0,
    ),
    netProfit,
    totalTrades,
    winningTrades,
    losingTrades,
    winRatePercent: totalTrades > 0 ? (winningTrades / totalTrades) * 100 : 0,
    ...profitFactorFromTotals(grossProfit, grossLoss),
    averageWinner:
      winningTrades > 0
        ? {
            netProfit: grossProfit / winningTrades,
            returnPercent:
              winningReturnPercentSum === null ? null : winningReturnPercentSum / winningTrades,
          }
        : null,
    averageLoser:
      losingTrades > 0
        ? {
            netProfit: -grossLoss / losingTrades,
            returnPercent:
              losingReturnPercentSum === null ? null : losingReturnPercentSum / losingTrades,
          }
        : null,
    largestWinner,
    largestLoser,
    averageTradeReturnPercent:
      returnPercentSum !== null && totalTrades > 0 ? returnPercentSum / totalTrades : null,
    medianTradeReturnPercent,
    medianTradeReturnEstimated:
      medianTradeReturnPercent === null ? null : (returnQuantileSketch?.estimated ?? null),
    expectancy: totalTrades > 0 ? netProfit / totalTrades : null,
    averageRMultiple:
      rMultipleTrades !== null && rMultipleTrades > 0 ? rMultipleSum / rMultipleTrades : null,
    rMultipleTrades,
    maxConsecutiveWins: tradeStatistics
      ? tradeStatistics.reduce((maximum, entry) => Math.max(maximum, entry.maxConsecutiveWins), 0)
      : null,
    maxConsecutiveLosses: tradeStatistics
      ? tradeStatistics.reduce((maximum, entry) => Math.max(maximum, entry.maxConsecutiveLosses), 0)
      : null,
    averageHoldingBars:
      holdingBarsSum !== null && totalTrades > 0 ? holdingBarsSum / totalTrades : null,
    averageHoldingMilliseconds:
      holdingMillisecondsSum !== null && totalTrades > 0
        ? holdingMillisecondsSum / totalTrades
        : null,
    longPerformance: tradeStatistics
      ? summarizeSidePerformance(tradeStatistics.map((entry) => entry.long))
      : null,
    shortPerformance: tradeStatistics
      ? summarizeSidePerformance(tradeStatistics.map((entry) => entry.short))
      : null,
  };
};

const finalizeCancelledBacktestRun = async (db: Db, row: BacktestRunRow): Promise<void> => {
  const stored = await loadStoredBacktestResults(db, row.id);
  let portfolioInitialCapital: number | undefined;
  let finalizationError: string | null = null;
  if (PORTFOLIO_CAPITAL_ENGINE_VERSIONS.has(row.engine_version)) {
    try {
      portfolioInitialCapital = compileProScript(frozenExecutionSource(row)).initialCapital;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      finalizationError = `Cancelled run has invalid frozen strategy metadata: ${detail}`.slice(
        0,
        2_000,
      );
    }
  }
  const summary = summarizeBacktestResults(row.target_count, stored, portfolioInitialCapital);
  const completed = summary.succeeded + summary.failed;
  await db.query(
    `with finalized as (
       update public.strategy_backtest_runs
          set completed_count = $2,
              succeeded_count = $3,
              failed_count = $4,
              summary = $5::jsonb,
              error = coalesce(error, $6),
              updated_at = now()
        where id = $1 and status = 'cancelled' and summary is null
        returning id
     )
     update public.strategy_backtest_results as result
        set metrics = result.metrics #- '{tradeStatistics,returnQuantileSketch}'
       from finalized
      where result.run_id = finalized.id and result.metrics is not null`,
    [
      row.id,
      completed,
      summary.succeeded,
      summary.failed,
      JSON.stringify(summary),
      finalizationError,
    ],
  );
};

const finalizeBacktestRun = async (
  db: Db,
  run: ClaimedBacktestRun,
  workerId: string,
  cancelled: boolean,
  portfolioInitialCapital?: number,
): Promise<void> => {
  const stored = await loadStoredBacktestResults(db, run.id);
  const summary = summarizeBacktestResults(run.progress.total, stored, portfolioInitialCapital);
  const completed = summary.succeeded + summary.failed;
  const status: BacktestRunStatus = cancelled
    ? 'cancelled'
    : summary.succeeded === 0
      ? 'failed'
      : summary.failed > 0
        ? 'partial'
        : 'completed';
  await db.query(
    `with finalized as (
       update public.strategy_backtest_runs
          set status = case when cancel_requested_at is not null then 'cancelled' else $3 end,
              completed_count = $4,
              succeeded_count = $5,
              failed_count = $6,
              summary = $7::jsonb,
              completed_at = now(),
              lease_owner = null,
              lease_expires_at = null,
              updated_at = now()
        where id = $1 and status = 'running' and lease_owner = $2
        returning id
     )
     update public.strategy_backtest_results as result
        set metrics = result.metrics #- '{tradeStatistics,returnQuantileSketch}'
       from finalized
      where result.run_id = finalized.id and result.metrics is not null`,
    [
      run.id,
      workerId,
      status,
      completed,
      summary.succeeded,
      summary.failed,
      JSON.stringify(summary),
    ],
  );
};

const failBacktestRun = async (
  db: Db,
  id: string,
  workerId: string,
  error: unknown,
): Promise<void> => {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 2_000);
  await db.query(
    `with finalized as (
       update public.strategy_backtest_runs
          set status = case when cancel_requested_at is not null then 'cancelled' else 'failed' end,
              error = case when cancel_requested_at is null then $3 else error end,
              completed_at = now(),
              lease_owner = null,
              lease_expires_at = null,
              updated_at = now()
        where id = $1 and status = 'running' and lease_owner = $2
        returning id
     )
     update public.strategy_backtest_results as result
        set metrics = result.metrics #- '{tradeStatistics,returnQuantileSketch}'
       from finalized
      where result.run_id = finalized.id and result.metrics is not null`,
    [id, workerId, message],
  );
};

const nextUtcDate = (time: number): number => {
  const date = new Date(time);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
};

const normalizeDateWindowPeriodCandles = (
  candles: readonly StrategyCandle[],
  timeframe: Interval,
): readonly StrategyCandle[] => {
  if (timeframe !== '1w' && timeframe !== '1M') return candles;
  const byPeriod = new Map<number, { rawTime: number; candle: StrategyCandle }>();
  for (const candle of candles) {
    const periodOpen = canonicalPeriodOpen(candle.time, timeframe);
    const current = byPeriod.get(periodOpen);
    if (!current || candle.time < current.rawTime) {
      byPeriod.set(periodOpen, {
        rawTime: candle.time,
        candle: { ...candle, time: periodOpen },
      });
    }
  }
  return [...byPeriod.values()].map(({ candle }) => candle);
};

const candleCloseTime = (time: number, timeframe: Interval, calendarWindow = false): number => {
  if (calendarWindow && timeframe === '1d') return nextUtcDate(time);
  if (calendarWindow && timeframe === '1w') {
    const date = new Date(time);
    const day = date.getUTCDay();
    const daysUntilSaturday = day === 6 ? 7 : (6 - day + 7) % 7;
    return Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate() + daysUntilSaturday,
    );
  }
  if (timeframe === '1M') {
    const date = new Date(time);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  }
  // The lake derives 4h/8h/12h stock candles from hourly bars inside
  // epoch-aligned buckets. A constituent can start just before the nominal
  // bucket end and close up to one hour later, so delay eligibility by that
  // source-bar width instead of admitting a later-restated aggregate early.
  const aggregationLag = HOURLY_AGGREGATED_INTERVALS.has(timeframe) ? INTERVAL_MS['1h'] : 0;
  return time + INTERVAL_MS[timeframe] + aggregationLag;
};

const nthWeekdayOfMonth = (
  year: number,
  month: number,
  weekday: number,
  occurrence: number,
): number => {
  const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay();
  return 1 + ((weekday - firstWeekday + 7) % 7) + (occurrence - 1) * 7;
};

const lastWeekdayOfMonth = (year: number, month: number, weekday: number): number => {
  const lastDate = new Date(Date.UTC(year, month + 1, 0));
  return lastDate.getUTCDate() - ((lastDate.getUTCDay() - weekday + 7) % 7);
};

const observedHoliday = (year: number, month: number, day: number): number => {
  const actual = Date.UTC(year, month, day);
  const weekday = new Date(actual).getUTCDay();
  if (weekday === 6) return actual - UTC_DAY_MS;
  if (weekday === 0) return actual + UTC_DAY_MS;
  return actual;
};

// Gregorian computus. Good Friday is the only exchange holiday that cannot be
// expressed as a fixed/nth weekday rule.
const easterSunday = (year: number): number => {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31) - 1;
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(year, month, day);
};

const marketHolidayCache = new Map<number, ReadonlySet<number>>();

const marketHolidaysForEventYear = (year: number): ReadonlySet<number> => {
  const cached = marketHolidayCache.get(year);
  if (cached) return cached;
  const holidays = new Set<number>([
    observedHoliday(year, 0, 1),
    Date.UTC(year, 0, nthWeekdayOfMonth(year, 0, 1, 3)),
    Date.UTC(year, 1, nthWeekdayOfMonth(year, 1, 1, 3)),
    easterSunday(year) - 2 * UTC_DAY_MS,
    Date.UTC(year, 4, lastWeekdayOfMonth(year, 4, 1)),
    observedHoliday(year, 6, 4),
    Date.UTC(year, 8, nthWeekdayOfMonth(year, 8, 1, 1)),
    Date.UTC(year, 10, nthWeekdayOfMonth(year, 10, 4, 4)),
    observedHoliday(year, 11, 25),
  ]);
  if (year >= 2022) holidays.add(observedHoliday(year, 5, 19));
  marketHolidayCache.set(year, holidays);
  return holidays;
};

const isUsTradingDay = (utcMidnight: number): boolean => {
  const date = new Date(utcMidnight);
  const weekday = date.getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  const year = date.getUTCFullYear();
  return ![year - 1, year, year + 1].some((eventYear) =>
    marketHolidaysForEventYear(eventYear).has(utcMidnight),
  );
};

const previousUsTradingDay = (utcMidnight: number): number => {
  let cursor = utcMidnight - UTC_DAY_MS;
  while (!isUsTradingDay(cursor)) cursor -= UTC_DAY_MS;
  return cursor;
};

const isEarlyClose = (utcMidnight: number): boolean => {
  const date = new Date(utcMidnight);
  const year = date.getUTCFullYear();
  const thanksgiving = Date.UTC(year, 10, nthWeekdayOfMonth(year, 10, 4, 4));
  if (utcMidnight === thanksgiving + UTC_DAY_MS) return true;
  return [observedHoliday(year, 6, 4), observedHoliday(year, 11, 25)].some(
    (holiday) => utcMidnight === previousUsTradingDay(holiday),
  );
};

const isEasternDaylightDate = (utcMidnight: number): boolean => {
  const date = new Date(utcMidnight);
  const year = date.getUTCFullYear();
  if (year < 2007) return false;
  const daylightStart = Date.UTC(year, 2, nthWeekdayOfMonth(year, 2, 0, 2));
  const daylightEnd = Date.UTC(year, 10, nthWeekdayOfMonth(year, 10, 0, 1));
  return utcMidnight >= daylightStart && utcMidnight < daylightEnd;
};

const usSessionBounds = (utcMidnight: number): { open: number; close: number } => {
  const utcOffsetHours = isEasternDaylightDate(utcMidnight) ? 4 : 5;
  return {
    open: utcMidnight + (9.5 + utcOffsetHours) * INTERVAL_MS['1h'],
    close:
      utcMidnight +
      (isEarlyClose(utcMidnight) ? 13 + utcOffsetHours : 16 + utcOffsetHours) * INTERVAL_MS['1h'],
  };
};

/**
 * Deterministic scheduled US regular-session bar-count heuristic used only to
 * set a minimum total cached-row admission floor for a frozen UTC date window.
 * It neither filters executed candles nor proves regular-session completeness;
 * exceptional exchange closures are intentionally outside this compact calendar.
 */
export const estimateExpectedBacktestBars = (
  timeframe: Interval,
  requestedBars: number,
  startTime: number,
  endTime: number,
  asOf: number,
): number => {
  const startDate = new Date(startTime);
  let scanStart = startTime;
  if (timeframe === '1w') {
    scanStart -= ((startDate.getUTCDay() + 6) % 7) * UTC_DAY_MS;
  } else if (timeframe === '1M') {
    scanStart = Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), 1);
  }
  const completionCutoff = Math.min(asOf, endTime);
  let previousPeriodKey = '';
  let expected = 0;
  const countCandidate = (candleOpen: number): boolean => {
    if (
      candleOpen >= startTime &&
      candleOpen < endTime &&
      candleCloseTime(candleOpen, timeframe, true) <= completionCutoff
    ) {
      expected += 1;
    }
    return expected >= requestedBars;
  };

  for (let day = scanStart; day < endTime; day += UTC_DAY_MS) {
    if (!isUsTradingDay(day)) continue;
    const { open, close } = usSessionBounds(day);
    if (timeframe === '1d') {
      if (countCandidate(open)) return requestedBars;
      continue;
    }
    if (timeframe === '1w' || timeframe === '1M') {
      const date = new Date(day);
      const weekStart = day - ((date.getUTCDay() + 6) % 7) * UTC_DAY_MS;
      const key =
        timeframe === '1w' ? `w:${weekStart}` : `m:${date.getUTCFullYear()}-${date.getUTCMonth()}`;
      if (key !== previousPeriodKey) {
        previousPeriodKey = key;
        const periodOpen =
          timeframe === '1w' ? weekStart : Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
        if (countCandidate(periodOpen)) return requestedBars;
      }
      continue;
    }
    if (HOURLY_AGGREGATED_INTERVALS.has(timeframe)) {
      const buckets = new Set<number>();
      for (let sourceOpen = open; sourceOpen < close; sourceOpen += INTERVAL_MS['1h']) {
        buckets.add(Math.floor(sourceOpen / INTERVAL_MS[timeframe]) * INTERVAL_MS[timeframe]);
      }
      for (const candleOpen of buckets) {
        if (countCandidate(candleOpen)) return requestedBars;
      }
      continue;
    }
    for (let candleOpen = open; candleOpen < close; candleOpen += INTERVAL_MS[timeframe]) {
      if (countCandidate(candleOpen)) return requestedBars;
    }
  }
  return expected;
};

export const selectCompletedBacktestCandles = (
  candles: readonly StrategyCandle[],
  timeframe: Interval,
  requestedBars: number,
  asOf: number,
  startTime: number | null = null,
  endTime: number | null = null,
): StrategyCandle[] => {
  const calendarWindow = startTime !== null && endTime !== null;
  const completionCutoff = endTime === null ? asOf : Math.min(asOf, endTime);
  const normalizedCandles = calendarWindow
    ? normalizeDateWindowPeriodCandles(candles, timeframe)
    : candles;
  const completed = normalizedCandles.filter(
    (candle) =>
      (startTime === null || candle.time >= startTime) &&
      (endTime === null || candle.time < endTime) &&
      candleCloseTime(candle.time, timeframe, calendarWindow) <= completionCutoff,
  );
  return completed.slice(-requestedBars).map((candle) => ({ ...candle }));
};

export interface BacktestWorkerDependencies {
  claim(workerId: string, leaseMs: number): Promise<ClaimedBacktestRun | null>;
  finalizeExpiredCancellations(): Promise<void>;
  cleanupExpiredRuns(retentionMs: number): Promise<number>;
  renew(
    id: string,
    workerId: string,
    leaseMs: number,
  ): Promise<{ cancellationRequested: boolean } | null>;
  pendingTargets(id: string): Promise<PendingBacktestTarget[]>;
  loadCandles(run: ClaimedBacktestRun, symbol: string): Promise<StrategyCandle[]>;
  record(
    id: string,
    workerId: string,
    leaseMs: number,
    write: BacktestResultWrite,
  ): Promise<boolean>;
  finalize(
    run: ClaimedBacktestRun,
    workerId: string,
    cancelled: boolean,
    portfolioInitialCapital?: number,
  ): Promise<void>;
  fail(id: string, workerId: string, error: unknown): Promise<void>;
  compile(source: string): CompiledProScript;
  run(
    program: CompiledProScript,
    candles: readonly StrategyCandle[],
  ): Pick<StrategyRunResult, 'metrics' | 'trades'>;
}

export interface BacktestWorkerOptions {
  workerId?: string;
  leaseMs?: number;
  pollMs?: number;
  retentionMs?: number;
  cleanupIntervalMs?: number;
  dependencies?: Partial<BacktestWorkerDependencies>;
}

export class BacktestWorker {
  private readonly dependencies: BacktestWorkerDependencies;
  private readonly workerId: string;
  private readonly leaseMs: number;
  private readonly pollMs: number;
  private readonly retentionMs: number;
  private readonly cleanupIntervalMs: number;
  private nextCleanupAt = 0;
  private controller: AbortController | null = null;
  private loopPromise: Promise<void> | null = null;
  private lastProgressAt: number | null = null;

  constructor(db: Db, options: BacktestWorkerOptions = {}) {
    this.workerId = options.workerId ?? `${hostname()}:${process.pid}:${randomUUID()}`;
    this.leaseMs = Math.max(5_000, options.leaseMs ?? 60_000);
    this.pollMs = Math.max(100, options.pollMs ?? 1_000);
    this.retentionMs = Math.max(1, options.retentionMs ?? BACKTEST_DEFAULT_RETENTION_MS);
    this.cleanupIntervalMs = Math.max(
      60_000,
      options.cleanupIntervalMs ?? BACKTEST_DEFAULT_CLEANUP_INTERVAL_MS,
    );
    const defaults: BacktestWorkerDependencies = {
      claim: (workerId, leaseMs) => claimBacktestRun(db, workerId, leaseMs),
      finalizeExpiredCancellations: () => finalizeExpiredCancelledRuns(db),
      cleanupExpiredRuns: (retentionMs) => deleteExpiredBacktestRuns(db, retentionMs),
      renew: (id, workerId, leaseMs) => renewBacktestLease(db, id, workerId, leaseMs),
      pendingTargets: (id) => listPendingBacktestTargets(db, id),
      loadCandles: async (run, symbol) => {
        try {
          const queryEnd = run.endTime === null ? run.asOf : Math.min(run.asOf, run.endTime - 1);
          if (
            run.startTime !== null &&
            run.endTime !== null &&
            (run.timeframe === '1w' || run.timeframe === '1M')
          ) {
            return await selectRangeCandles(
              db,
              'stocks',
              symbol,
              run.timeframe,
              run.startTime,
              queryEnd,
            );
          }
          return await selectLatestCandles(
            db,
            'stocks',
            symbol,
            run.timeframe,
            queryEnd,
            run.requestedBars + 2,
          );
        } catch (error) {
          throw new BacktestStorageError('Cached candle storage is temporarily unavailable.', {
            cause: error,
          });
        }
      },
      record: (id, workerId, leaseMs, write) =>
        recordBacktestResult(db, id, workerId, leaseMs, write),
      finalize: (run, workerId, cancelled, portfolioInitialCapital) =>
        finalizeBacktestRun(db, run, workerId, cancelled, portfolioInitialCapital),
      fail: (id, workerId, error) => failBacktestRun(db, id, workerId, error),
      compile: compileProScript,
      run: (program, candles) => runCompiledProScript(program, candles),
    };
    this.dependencies = { ...defaults, ...options.dependencies };
  }

  start(): void {
    if (this.loopPromise) return;
    this.controller = new AbortController();
    this.loopPromise = this.loop(this.controller.signal).finally(() => {
      this.controller = null;
      this.loopPromise = null;
    });
  }

  async stop(): Promise<void> {
    this.controller?.abort();
    await this.loopPromise;
  }

  /** Successful idle polls and lease renewals prove worker progress without exposing run details. */
  health(): { running: boolean; lastProgressAt: number | null; pollMs: number; leaseMs: number } {
    return {
      running: this.controller !== null && !this.controller.signal.aborted,
      lastProgressAt: this.lastProgressAt,
      pollMs: this.pollMs,
      leaseMs: this.leaseMs,
    };
  }

  async runOnce(): Promise<boolean> {
    const now = Date.now();
    if (now >= this.nextCleanupAt) {
      this.nextCleanupAt = now + this.cleanupIntervalMs;
      await this.dependencies.cleanupExpiredRuns(this.retentionMs);
    }
    await this.dependencies.finalizeExpiredCancellations();
    const run = await this.dependencies.claim(this.workerId, this.leaseMs);
    this.lastProgressAt = Date.now();
    if (!run) return false;
    await this.process(run);
    return true;
  }

  private async loop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        const worked = await this.runOnce();
        if (!worked) await delay(this.pollMs, undefined, { signal });
      } catch (error) {
        if (signal.aborted) return;
        console.error('[market-data] backtest worker iteration failed:', error);
        await delay(this.pollMs, undefined, { signal }).catch(() => {});
      }
    }
  }

  private async process(run: ClaimedBacktestRun): Promise<void> {
    if (!BACKTEST_SUPPORTED_ENGINE_VERSIONS.has(run.engineVersion)) {
      await this.dependencies.fail(
        run.id,
        this.workerId,
        new Error(
          `Backtest engine version ${run.engineVersion} cannot resume on ${BACKTEST_ENGINE_VERSION}.`,
        ),
      );
      return;
    }
    if (
      (run.strategyLanguage === 'python') !==
      PYTHON_BACKTEST_ENGINE_VERSIONS.has(run.engineVersion)
    ) {
      await this.dependencies.fail(
        run.id,
        this.workerId,
        new Error('Backtest strategy language does not match its frozen engine version.'),
      );
      return;
    }
    const usesPortfolioCapital = PORTFOLIO_CAPITAL_ENGINE_VERSIONS.has(run.engineVersion);
    let program: CompiledProScript;
    try {
      // Compilation is deliberately once per claimed run, never once per symbol.
      if (run.strategyLanguage === 'python' && !run.loweredStrategySource) {
        throw new Error('Python backtest is missing its frozen lowered strategy source.');
      }
      program = this.dependencies.compile(
        run.strategyLanguage === 'python' ? run.loweredStrategySource! : run.strategySource,
      );
    } catch (error) {
      await this.dependencies.fail(run.id, this.workerId, error);
      return;
    }

    const portfolioInitialCapital = usesPortfolioCapital ? program.initialCapital : undefined;
    const executionProgram = usesPortfolioCapital
      ? {
          ...program,
          initialCapital: program.initialCapital / Math.max(1, run.progress.total),
        }
      : program;

    const targets = await this.dependencies.pendingTargets(run.id);
    const expectedBars =
      run.startTime !== null && run.endTime !== null
        ? estimateExpectedBacktestBars(
            run.timeframe,
            run.requestedBars,
            run.startTime,
            run.endTime,
            run.asOf,
          )
        : run.requestedBars;
    const fullMinimumBars = Math.max(2, Math.ceil(expectedBars * BACKTEST_FULL_MIN_COVERAGE));
    for (const target of targets) {
      if (this.controller?.signal.aborted) return;
      const control = await this.dependencies.renew(run.id, this.workerId, this.leaseMs);
      this.lastProgressAt = Date.now();
      if (!control) return;
      if (control.cancellationRequested) {
        await this.dependencies.finalize(run, this.workerId, true, portfolioInitialCapital);
        return;
      }

      let candles: StrategyCandle[] = [];
      let write: BacktestResultWrite;
      try {
        candles = selectCompletedBacktestCandles(
          await this.dependencies.loadCandles(run, target.symbol),
          run.timeframe,
          run.requestedBars,
          run.asOf,
          run.startTime,
          run.endTime,
        );
        const minimumBars = run.scope === 'full' ? fullMinimumBars : 2;
        if (candles.length < minimumBars) {
          throw new Error(
            run.scope === 'full'
              ? `Insufficient cached history: ${candles.length} completed bars; ${minimumBars} required (${run.startTime === null ? `${Math.round(BACKTEST_FULL_MIN_COVERAGE * 100)}% coverage` : `${Math.round(BACKTEST_FULL_MIN_COVERAGE * 100)}% minimum total-row floor from a ${expectedBars}-bar scheduled-session estimate`}).`
              : 'Fewer than two completed cached candles were available.',
          );
        }
        const execution = this.dependencies.run(executionProgram, candles);
        const metrics = normalizeStrategyMetrics(execution.metrics);
        write = {
          symbol: target.symbol,
          status: 'success',
          barsUsed: candles.length,
          historyStart: candles[0].time,
          historyEnd: candles[candles.length - 1].time,
          metrics,
          trades: execution.trades.map((trade) => ({ ...trade })),
          error: null,
        };
      } catch (error) {
        // Database/infrastructure outages are retryable run-level failures. Do
        // not freeze thousands of permanent symbol errors during an outage;
        // leave the run leased until recovery can reclaim it.
        if (error instanceof BacktestStorageError) throw error;
        write = {
          symbol: target.symbol,
          status: 'error',
          barsUsed: candles.length,
          historyStart: candles[0]?.time ?? null,
          historyEnd: candles.at(-1)?.time ?? null,
          metrics: null,
          trades: [],
          error: (error instanceof Error ? error.message : String(error)).slice(0, 2_000),
        };
      }

      const leaseOwned = await this.dependencies.record(run.id, this.workerId, this.leaseMs, write);
      if (!leaseOwned) return;
      await yieldToEventLoop();
    }

    const control = await this.dependencies.renew(run.id, this.workerId, this.leaseMs);
    if (!control) return;
    await this.dependencies.finalize(
      run,
      this.workerId,
      control.cancellationRequested,
      portfolioInitialCapital,
    );
  }
}

export const isTerminalBacktestStatus = (status: BacktestRunStatus): boolean =>
  TERMINAL_STATUSES.has(status);
