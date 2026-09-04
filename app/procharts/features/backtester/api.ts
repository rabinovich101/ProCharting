import { getSupabaseBrowserClient } from '@/features/auth/lib/supabaseBrowserClient';
import type { MarketCapFilter, UniverseIndexId } from '@/lib/universeFilters';
import { readApiErrorMessage } from '@/lib/api-error';

export type BacktesterScope = 'selected' | 'all';
export type BacktesterStrategyLanguage = 'proscript' | 'python';

export type BacktesterRunState =
  | 'queued'
  | 'running'
  | 'completed'
  | 'partial'
  | 'cancelled'
  | 'failed';

export type BacktesterResultStatus = 'queued' | 'running' | 'success' | 'error' | 'cancelled';

export interface UniverseSecurity {
  symbol: string;
  name: string;
  exchange: string;
  type?: string;
  marketCap?: number;
}

export interface UniverseResponse {
  items: UniverseSecurity[];
  total: number;
  filteredTotal: number;
  version: string;
  hash: string;
  offset: number;
  limit: number;
  nextOffset: number | null;
}

export interface BacktesterSidePerformance {
  netProfit: number | null;
  totalTrades: number | null;
  winningTrades: number | null;
  losingTrades: number | null;
  winRatePercent: number | null;
  averageTradeReturnPercent: number | null;
  profitFactor: number | null;
}

export interface BacktesterSummary {
  summarySchemaVersion: number;
  tradeStatisticsComplete: boolean;
  netProfit: number | null;
  profitable: number;
  capitalWeightedReturnPercent: number;
  medianReturnPercent: number;
  worstDrawdownPercent: number;
  totalTrades: number;
  winRatePercent: number;
  profitFactor: number | null;
  winningTrades: number | null;
  losingTrades: number | null;
  averageWinner: number | null;
  averageWinnerReturnPercent: number | null;
  averageLoser: number | null;
  averageLoserReturnPercent: number | null;
  largestWinner: number | null;
  largestWinnerReturnPercent: number | null;
  largestLoser: number | null;
  largestLoserReturnPercent: number | null;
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
  longPerformance: BacktesterSidePerformance | null;
  shortPerformance: BacktesterSidePerformance | null;
}

export interface BacktesterRun {
  id: string;
  engineVersion: string;
  strategyLanguage: BacktesterStrategyLanguage;
  scope: BacktesterScope | null;
  state: BacktesterRunState;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  createdAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  summary: BacktesterSummary | null;
  timeframe: string;
  requestedBars: number;
  startTime: string | null;
  endTime: string | null;
  asOf: string | null;
  universeVersion: string | null;
}

export interface CreateBacktesterRunInput {
  accessToken: string;
  requestId: string;
  scope: BacktesterScope;
  strategyLanguage: BacktesterStrategyLanguage;
  symbols?: string[];
  timeframe: string;
  bars: number;
  source: string;
  universeVersion?: string;
  startTime?: number;
  endTime?: number;
  asOf?: number;
}

export class BacktesterApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'BacktesterApiError';
    this.status = status;
  }
}

export class BacktesterResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BacktesterResponseError';
  }
}

export interface BacktesterResultRow {
  ordinal: number | null;
  symbol: string;
  name: string;
  exchange: string;
  status: BacktesterResultStatus;
  bars: number | null;
  rangeStart: string | null;
  rangeEnd: string | null;
  netReturnPercent: number | null;
  buyHoldReturnPercent: number | null;
  excessReturnPercent: number | null;
  maxDrawdownPercent: number | null;
  totalTrades: number | null;
  winRatePercent: number | null;
  profitFactor: number | null;
  error: string | null;
}

export interface BacktesterResultsPage {
  items: BacktesterResultRow[];
  total: number;
  offset: number;
  limit: number;
  summary: BacktesterSummary | null;
  nextOffset: number | null;
}

export interface BacktesterResultsQuery {
  offset: number;
  limit: number;
  query?: string;
  status?: 'all' | 'success' | 'error' | 'queued';
}

export interface BacktesterTradeRow {
  symbol: string;
  tradeOrdinal: number;
  side: 'long' | 'short';
  entryTime: number;
  exitTime: number;
  quantity: number;
  entryPrice: number;
  exitPrice: number;
  totalCommission: number;
  netPnl: number;
  exitReason: string;
}

/**
 * Columns the ledger can be ordered by. The names match the service whitelist
 * exactly — a sort the service does not recognise is a 400, never a silently
 * unsorted page.
 */
export const BACKTESTER_TRADE_SORTS = [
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
] as const;

export type BacktesterTradeSort = (typeof BACKTESTER_TRADE_SORTS)[number];
export type BacktesterSortDirection = 'asc' | 'desc';

export interface BacktesterTradesPage {
  items: BacktesterTradeRow[];
  total: number;
  query: string;
  /** null = the ledger's own order: run target order, then trade ordinal. */
  sort: BacktesterTradeSort | null;
  direction: BacktesterSortDirection;
  offset: number;
  limit: number;
  nextOffset: number | null;
}

export interface BacktesterTradesQuery {
  offset: number;
  limit: number;
  query?: string;
  sort?: BacktesterTradeSort | null;
  direction?: BacktesterSortDirection;
}

type JsonRecord = Record<string, unknown>;

const asRecord = (value: unknown): JsonRecord | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;

const firstRecord = (record: JsonRecord, keys: readonly string[]) => {
  for (const key of keys) {
    const candidate = asRecord(record[key]);
    if (candidate) return candidate;
  }
  return record;
};

const firstArray = (record: JsonRecord, keys: readonly string[]) => {
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key] as unknown[];
  }
  return [];
};

const readString = (record: JsonRecord | null, keys: readonly string[], fallback = ''): string => {
  if (!record) return fallback;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return fallback;
};

const readNumber = (record: JsonRecord | null, keys: readonly string[]): number | null => {
  if (!record) return null;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim()) {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
};

const readCount = (record: JsonRecord | null, keys: readonly string[]) =>
  Math.max(0, Math.floor(readNumber(record, keys) ?? 0));

const readNullableCount = (record: JsonRecord | null, keys: readonly string[]) => {
  const value = readNumber(record, keys);
  return value === null ? null : Math.max(0, Math.floor(value));
};

const readBoolean = (record: JsonRecord | null, keys: readonly string[], fallback = false) => {
  if (!record) return fallback;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'boolean') return value;
    if (value === 1 || value === 'true') return true;
    if (value === 0 || value === 'false') return false;
  }
  return fallback;
};

const readNullableBoolean = (record: JsonRecord | null, keys: readonly string[]) => {
  if (!record) return null;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'boolean') return value;
    if (value === 1 || value === 'true') return true;
    if (value === 0 || value === 'false') return false;
  }
  return null;
};

const readRecord = (record: JsonRecord, keys: readonly string[]) => {
  for (const key of keys) {
    const value = asRecord(record[key]);
    if (value) return value;
  }
  return null;
};

const readProfitFactor = (record: JsonRecord | null): number | null => {
  const state = readString(record, ['profitFactorState', 'profit_factor_state']).toLowerCase();
  if (state === 'infinite') return Number.POSITIVE_INFINITY;
  if (state === 'undefined') return null;
  return readNumber(record, ['profitFactor', 'profit_factor']);
};

const normalizeSidePerformance = (value: unknown): BacktesterSidePerformance | null => {
  const record = asRecord(value);
  if (!record) return null;
  return {
    netProfit: readNumber(record, ['netProfit', 'net_profit']),
    totalTrades: readNullableCount(record, ['totalTrades', 'total_trades']),
    winningTrades: readNullableCount(record, ['winningTrades', 'winning_trades']),
    losingTrades: readNullableCount(record, ['losingTrades', 'losing_trades']),
    winRatePercent: readNumber(record, ['winRatePercent', 'win_rate_percent']),
    averageTradeReturnPercent: readNumber(record, [
      'averageTradeReturnPercent',
      'average_trade_return_percent',
      'averageReturnPercent',
      'average_return_percent',
    ]),
    profitFactor: readProfitFactor(record),
  };
};

const readNullableDate = (record: JsonRecord, keys: readonly string[]) => {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value;
    if (typeof value === 'number' && Number.isFinite(value)) {
      return new Date(value).toISOString();
    }
  }
  return null;
};

const normalizeSummary = (value: unknown): BacktesterSummary | null => {
  const record = asRecord(value);
  if (!record) return null;
  const longPerformance = readRecord(record, ['longPerformance', 'long_performance']);
  const shortPerformance = readRecord(record, ['shortPerformance', 'short_performance']);
  const averageWinner = readRecord(record, ['averageWinner', 'average_winner']);
  const averageLoser = readRecord(record, ['averageLoser', 'average_loser']);
  const largestWinner = readRecord(record, ['largestWinner', 'largest_winner']);
  const largestLoser = readRecord(record, ['largestLoser', 'largest_loser']);
  return {
    summarySchemaVersion:
      readNullableCount(record, [
        'summarySchemaVersion',
        'summary_schema_version',
        'schemaVersion',
        'schema_version',
      ]) ?? 1,
    tradeStatisticsComplete: readBoolean(record, [
      'tradeStatisticsComplete',
      'trade_statistics_complete',
    ]),
    netProfit: readNumber(record, ['netProfit', 'net_profit']),
    profitable: readCount(record, ['profitable']),
    capitalWeightedReturnPercent:
      readNumber(record, [
        'capitalWeightedReturnPercent',
        'capital_weighted_return_percent',
        'meanReturnPercent',
      ]) ?? 0,
    medianReturnPercent: readNumber(record, ['medianReturnPercent', 'median_return_percent']) ?? 0,
    worstDrawdownPercent:
      readNumber(record, ['worstDrawdownPercent', 'worst_drawdown_percent']) ?? 0,
    totalTrades: readCount(record, ['totalTrades', 'total_trades']),
    winRatePercent: readNumber(record, ['winRatePercent', 'win_rate_percent']) ?? 0,
    profitFactor: readProfitFactor(record),
    winningTrades: readNullableCount(record, ['winningTrades', 'winning_trades']),
    losingTrades: readNullableCount(record, ['losingTrades', 'losing_trades']),
    averageWinner:
      readNumber(averageWinner, ['netProfit', 'net_profit']) ??
      readNumber(record, [
        'averageWinnerAmount',
        'average_winner_amount',
        'averageWinner',
        'average_winner',
      ]),
    averageWinnerReturnPercent:
      readNumber(averageWinner, ['returnPercent', 'return_percent']) ??
      readNumber(record, ['averageWinnerReturnPercent', 'average_winner_return_percent']),
    averageLoser:
      readNumber(averageLoser, ['netProfit', 'net_profit']) ??
      readNumber(record, [
        'averageLoserAmount',
        'average_loser_amount',
        'averageLoser',
        'average_loser',
      ]),
    averageLoserReturnPercent:
      readNumber(averageLoser, ['returnPercent', 'return_percent']) ??
      readNumber(record, ['averageLoserReturnPercent', 'average_loser_return_percent']),
    largestWinner:
      readNumber(largestWinner, ['netProfit', 'net_profit']) ??
      readNumber(record, [
        'largestWinnerAmount',
        'largest_winner_amount',
        'largestWinner',
        'largest_winner',
      ]),
    largestWinnerReturnPercent:
      readNumber(largestWinner, ['returnPercent', 'return_percent']) ??
      readNumber(record, ['largestWinnerReturnPercent', 'largest_winner_return_percent']),
    largestLoser:
      readNumber(largestLoser, ['netProfit', 'net_profit']) ??
      readNumber(record, [
        'largestLoserAmount',
        'largest_loser_amount',
        'largestLoser',
        'largest_loser',
      ]),
    largestLoserReturnPercent:
      readNumber(largestLoser, ['returnPercent', 'return_percent']) ??
      readNumber(record, ['largestLoserReturnPercent', 'largest_loser_return_percent']),
    averageTradeReturnPercent: readNumber(record, [
      'averageTradeReturnPercent',
      'average_trade_return_percent',
    ]),
    medianTradeReturnPercent: readNumber(record, [
      'medianTradeReturnPercent',
      'median_trade_return_percent',
    ]),
    medianTradeReturnEstimated: readNullableBoolean(record, [
      'medianTradeReturnEstimated',
      'median_trade_return_estimated',
    ]),
    expectancy: readNumber(record, ['expectancy']),
    averageRMultiple: readNumber(record, ['averageRMultiple', 'average_r_multiple']),
    rMultipleTrades: readNullableCount(record, ['rMultipleTrades', 'r_multiple_trades']),
    maxConsecutiveWins: readNullableCount(record, ['maxConsecutiveWins', 'max_consecutive_wins']),
    maxConsecutiveLosses: readNullableCount(record, [
      'maxConsecutiveLosses',
      'max_consecutive_losses',
    ]),
    averageHoldingBars: readNumber(record, ['averageHoldingBars', 'average_holding_bars']),
    averageHoldingMilliseconds: readNumber(record, [
      'averageHoldingMilliseconds',
      'average_holding_milliseconds',
    ]),
    longPerformance: normalizeSidePerformance(longPerformance),
    shortPerformance: normalizeSidePerformance(shortPerformance),
  };
};

const normalizeRunState = (value: string): BacktesterRunState => {
  switch (value.toLowerCase()) {
    case 'running':
    case 'processing':
      return 'running';
    case 'complete':
    case 'completed':
    case 'succeeded':
    case 'success':
      return 'completed';
    case 'partial':
    case 'completed_with_errors':
      return 'partial';
    case 'cancelled':
    case 'canceled':
      return 'cancelled';
    case 'error':
    case 'failed':
      return 'failed';
    default:
      return 'queued';
  }
};

const normalizeStrategyLanguage = (record: JsonRecord): BacktesterStrategyLanguage => {
  const value = readString(record, ['strategyLanguage', 'strategy_language']).toLowerCase();
  if (!value || value === 'proscript') return 'proscript';
  if (value === 'python') return 'python';
  throw new BacktesterResponseError(
    `The backtester returned an unsupported strategy language: "${value}".`,
  );
};

const normalizeRun = (payload: unknown): BacktesterRun => {
  const payloadRecord = asRecord(payload);
  if (!payloadRecord) {
    throw new BacktesterResponseError('The backtester returned an invalid run payload.');
  }
  const record = firstRecord(payloadRecord, ['run', 'job']);
  const id =
    readString(record, ['id', 'runId', 'run_id']) ||
    readString(payloadRecord, ['id', 'runId', 'run_id']);
  if (!id) throw new BacktesterResponseError('The backtester did not return a run id.');

  const summaryRecord = record.summary ?? payloadRecord.summary;
  const progress = asRecord(record.progress) ?? asRecord(payloadRecord.progress);
  const total =
    readCount(progress, ['total']) ||
    readCount(record, ['total', 'requested', 'symbolCount', 'symbol_count']);
  const completed =
    readCount(progress, ['completed']) ||
    readCount(record, ['completed', 'processed', 'completedCount']);
  const succeeded =
    readCount(progress, ['succeeded']) ||
    readCount(record, ['succeeded', 'successful', 'successCount']);
  const failed =
    readCount(progress, ['failed']) || readCount(record, ['failed', 'failureCount', 'errorCount']);

  const rawScope = readString(record, ['scope']).toLowerCase();

  return {
    id,
    engineVersion: readString(record, ['engineVersion', 'engine_version']),
    strategyLanguage: normalizeStrategyLanguage(record),
    scope:
      rawScope === 'full' || rawScope === 'all'
        ? 'all'
        : rawScope === 'selected'
          ? 'selected'
          : null,
    state: normalizeRunState(readString(record, ['state', 'status'], 'queued')),
    total,
    completed,
    succeeded,
    failed,
    createdAt: readNullableDate(record, ['createdAt', 'created_at']),
    startedAt: readNullableDate(record, ['startedAt', 'started_at']),
    finishedAt: readNullableDate(record, ['finishedAt', 'finished_at', 'completedAt']),
    error: readString(record, ['error', 'message']) || null,
    summary: normalizeSummary(summaryRecord),
    timeframe: readString(record, ['timeframe']),
    requestedBars: readCount(record, ['requestedBars', 'requested_bars', 'bars']),
    startTime: readNullableDate(record, ['startTime', 'start_time']),
    endTime: readNullableDate(record, ['endTime', 'end_time', 'endBefore', 'end_before']),
    asOf: readNullableDate(record, ['asOf', 'as_of']),
    universeVersion: readString(record, ['universeVersion', 'universe_version']) || null,
  };
};

const normalizeUniverseSecurity = (value: unknown): UniverseSecurity | null => {
  if (typeof value === 'string') {
    const symbol = value.trim().toUpperCase();
    return symbol ? { symbol, name: symbol, exchange: 'US' } : null;
  }
  const record = asRecord(value);
  if (!record) return null;
  const symbol = readString(record, ['symbol', 'ticker']).toUpperCase();
  if (!symbol) return null;
  const type = readString(record, ['type', 'securityType', 'security_type']);
  const marketCap = readNumber(record, ['marketCap', 'market_cap', 'market_cap_basic']);
  return {
    symbol,
    name: readString(record, ['name', 'companyName', 'company_name', 'description'], symbol),
    exchange: readString(record, ['exchange', 'market', 'venue'], 'US'),
    ...(type ? { type } : {}),
    ...(marketCap !== null && marketCap > 0 ? { marketCap } : {}),
  };
};

const normalizeResultStatus = (value: string): BacktesterResultStatus => {
  switch (value.toLowerCase()) {
    case 'complete':
    case 'completed':
    case 'success':
    case 'succeeded':
      return 'success';
    case 'error':
    case 'failed':
      return 'error';
    case 'running':
    case 'processing':
      return 'running';
    case 'cancelled':
    case 'canceled':
      return 'cancelled';
    default:
      return 'queued';
  }
};

const normalizeResultRow = (value: unknown): BacktesterResultRow | null => {
  const record = asRecord(value);
  if (!record) return null;
  const stock = asRecord(record.stock) ?? asRecord(record.security);
  const result = asRecord(record.result);
  const metrics = asRecord(record.metrics) ?? asRecord(result?.metrics);
  const symbol = (
    readString(record, ['symbol', 'ticker']) || readString(stock, ['symbol', 'ticker'])
  ).toUpperCase();
  if (!symbol) return null;

  const netReturnPercent =
    readNumber(record, ['netReturnPercent', 'net_return_percent', 'netProfitPercent']) ??
    readNumber(metrics, ['netProfitPercent', 'net_return_percent']);
  const buyHoldReturnPercent =
    readNumber(record, [
      'buyHoldReturnPercent',
      'buy_hold_return_percent',
      'buyAndHoldReturnPercent',
    ]) ?? readNumber(metrics, ['buyAndHoldReturnPercent', 'buy_hold_return_percent']);
  const explicitExcess = readNumber(record, ['excessReturnPercent', 'excess_return_percent']);
  const profitFactorState = (
    readString(record, ['profitFactorState', 'profit_factor_state']) ||
    readString(metrics, ['profitFactorState', 'profit_factor_state'])
  ).toLowerCase();
  const profitFactor =
    profitFactorState === 'infinite'
      ? Number.POSITIVE_INFINITY
      : profitFactorState === 'undefined'
        ? null
        : (readNumber(record, ['profitFactor', 'profit_factor']) ??
          readNumber(metrics, ['profitFactor', 'profit_factor']));

  return {
    ordinal: readNumber(record, ['ordinal', 'index']),
    symbol,
    name:
      readString(record, ['name', 'companyName']) ||
      readString(stock, ['name', 'companyName'], symbol),
    exchange:
      readString(record, ['exchange', 'market', 'venue']) ||
      readString(stock, ['exchange', 'market', 'venue'], 'US'),
    status: normalizeResultStatus(readString(record, ['status', 'state'], 'queued')),
    bars:
      readNumber(record, ['bars', 'barsUsed', 'bars_used', 'testedBars', 'tested_bars']) ??
      readNumber(result, ['bars', 'testedBars']),
    rangeStart:
      readString(record, [
        'rangeStart',
        'range_start',
        'historyStart',
        'history_start',
        'startTime',
        'start_time',
      ]) || null,
    rangeEnd:
      readString(record, [
        'rangeEnd',
        'range_end',
        'historyEnd',
        'history_end',
        'endTime',
        'end_time',
      ]) || null,
    netReturnPercent,
    buyHoldReturnPercent,
    excessReturnPercent:
      explicitExcess ??
      (netReturnPercent !== null && buyHoldReturnPercent !== null
        ? netReturnPercent - buyHoldReturnPercent
        : null),
    maxDrawdownPercent:
      readNumber(record, ['maxDrawdownPercent', 'max_drawdown_percent']) ??
      readNumber(metrics, ['maxDrawdownPercent', 'max_drawdown_percent']),
    totalTrades:
      readNumber(record, ['totalTrades', 'total_trades', 'trades']) ??
      readNumber(metrics, ['totalTrades', 'total_trades']),
    winRatePercent:
      readNumber(record, ['winRatePercent', 'win_rate_percent']) ??
      readNumber(metrics, ['winRatePercent', 'win_rate_percent']),
    profitFactor,
    error: readString(record, ['error', 'message']) || null,
  };
};

const normalizeTradeSort = (value: unknown): BacktesterTradeSort | null =>
  typeof value === 'string' && (BACKTESTER_TRADE_SORTS as readonly string[]).includes(value)
    ? (value as BacktesterTradeSort)
    : null;

const normalizeTradeRow = (value: unknown): BacktesterTradeRow | null => {
  const record = asRecord(value);
  if (!record) return null;
  const symbol = readString(record, ['symbol', 'ticker']).toUpperCase();
  const side = readString(record, ['side']).toLowerCase();
  const tradeOrdinal = readNumber(record, ['tradeOrdinal', 'trade_ordinal', 'ordinal']);
  const entryTime = readNumber(record, ['entryTime', 'entry_time']);
  const exitTime = readNumber(record, ['exitTime', 'exit_time']);
  const quantity = readNumber(record, ['quantity', 'qty']);
  const entryPrice = readNumber(record, ['entryPrice', 'entry_price']);
  const exitPrice = readNumber(record, ['exitPrice', 'exit_price']);
  const totalCommission = readNumber(record, ['totalCommission', 'total_commission', 'fees']);
  const netPnl = readNumber(record, ['netPnl', 'net_pnl', 'netProfit', 'net_profit']);
  const exitReason = readString(record, ['exitReason', 'exit_reason']);
  if (
    !symbol ||
    (side !== 'long' && side !== 'short') ||
    tradeOrdinal === null ||
    tradeOrdinal < 0 ||
    entryTime === null ||
    exitTime === null ||
    quantity === null ||
    entryPrice === null ||
    exitPrice === null ||
    totalCommission === null ||
    netPnl === null ||
    !exitReason
  ) {
    return null;
  }
  return {
    symbol,
    tradeOrdinal: Math.floor(tradeOrdinal),
    side,
    entryTime,
    exitTime,
    quantity,
    entryPrice,
    exitPrice,
    totalCommission,
    netPnl,
    exitReason,
  };
};

const errorMessageFromPayload = (payload: unknown, fallback: string) => {
  const record = asRecord(payload);
  if (!record) return fallback;
  // `readApiErrorMessage` covers our own routes; `message`/`detail` cover the Python
  // backtester service, which this client also talks to and which shapes errors its own way.
  const structured = readApiErrorMessage(record, '');
  return structured || readString(record, ['message', 'detail'], fallback);
};

const requestJson = async (url: string, init?: RequestInit) => {
  const response = await fetch(url, {
    cache: 'no-store',
    ...init,
    headers: {
      accept: 'application/json',
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  // Aborting mid-body rejects `json()`; swallowing that would hand callers a
  // null payload they report as a failed request rather than a cancelled one.
  const payload: unknown = await response.json().catch((error: unknown) => {
    init?.signal?.throwIfAborted();
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return null;
  });
  if (!response.ok) {
    throw new BacktesterApiError(
      errorMessageFromPayload(payload, `Backtester request failed (${response.status}).`),
      response.status,
    );
  }
  return payload;
};

/**
 * The run-scoped routes (`/api/backtester/runs/:id/...`) now verify a Supabase
 * bearer token, so every call has to carry one.
 *
 * The token is read per call rather than captured once: a poll runs for the
 * lifetime of a backtest, which outlives the hour-long access token, and
 * `getSession()` hands back a refreshed one. Reading it from the memoized
 * browser client is a storage read, not a network round-trip.
 */
export const backtesterAccessToken = async (): Promise<string> => {
  const supabase = getSupabaseBrowserClient();
  const { data } = supabase
    ? await supabase.auth.getSession()
    : { data: { session: null } };
  const token = data.session?.access_token;
  if (!token) {
    throw new BacktesterApiError('Your session expired. Log in again to backtest.', 401);
  }
  return token;
};

const authorizedRequestJson = async (url: string, init?: RequestInit) =>
  requestJson(url, {
    ...init,
    headers: { ...init?.headers, Authorization: `Bearer ${await backtesterAccessToken()}` },
  });

export const searchBacktesterUniverse = async (
  query: string,
  limit = 50,
  signal?: AbortSignal,
): Promise<UniverseResponse> => {
  const params = new URLSearchParams({
    q: query.trim(),
    offset: '0',
    limit: String(Math.min(50, Math.max(1, Math.floor(limit)))),
  });
  const payload = await requestJson(`/api/backtester/universe?${params}`, { signal });
  const record = asRecord(payload);
  if (!record) throw new Error('The universe endpoint returned an invalid payload.');
  const items = firstArray(record, ['items', 'rows', 'symbols'])
    .map(normalizeUniverseSecurity)
    .filter((item): item is UniverseSecurity => item !== null)
    .slice(0, 50);
  return {
    items,
    total: readCount(record, ['total', 'count', 'universeSize', 'universe_size']),
    filteredTotal: readCount(record, ['filteredTotal', 'filtered_total', 'matchCount']),
    version: readString(record, ['version']),
    hash: readString(record, ['hash']),
    offset: readCount(record, ['offset']),
    limit: readCount(record, ['limit']) || Math.min(50, Math.max(1, Math.floor(limit))),
    nextOffset: readNumber(record, ['nextOffset', 'next_offset']),
  };
};

export interface ScreenUniverseInput {
  index: UniverseIndexId | null;
  cap: MarketCapFilter | null;
  query: string;
}

export interface ScreenUniverseResponse {
  items: UniverseSecurity[];
  total: number;
  filteredTotal: number;
}

/**
 * Index/market-cap screening. Unlike `searchBacktesterUniverse` this returns the
 * whole filtered set — the picker pages it client-side so "Add all" can act on
 * every match rather than the first page.
 */
export const screenBacktesterUniverse = async (
  { index, cap, query }: ScreenUniverseInput,
  signal?: AbortSignal,
): Promise<ScreenUniverseResponse> => {
  const params = new URLSearchParams();
  if (index) params.set('index', index);
  if (cap) {
    params.set('capOp', cap.operator);
    params.set('capValue', String(cap.value));
    if (cap.valueTo !== undefined) params.set('capValueTo', String(cap.valueTo));
  }
  const trimmedQuery = query.trim();
  if (trimmedQuery) params.set('q', trimmedQuery);

  const payload = await requestJson(`/api/backtester/screen?${params}`, { signal });
  const record = asRecord(payload);
  if (!record) throw new Error('The screening endpoint returned an invalid payload.');
  const items = firstArray(record, ['items', 'rows', 'symbols'])
    .map(normalizeUniverseSecurity)
    .filter((item): item is UniverseSecurity => item !== null);
  return {
    items,
    total: readCount(record, ['total', 'count']),
    filteredTotal: readCount(record, ['filteredTotal', 'filtered_total']) || items.length,
  };
};

export const createBacktesterRun = async (
  input: CreateBacktesterRunInput,
  signal?: AbortSignal,
) => {
  const run = normalizeRun(
    await requestJson('/api/backtester/runs', {
      method: 'POST',
      headers: { Authorization: `Bearer ${input.accessToken}` },
      body: JSON.stringify({
        requestId: input.requestId,
        scope: input.scope === 'all' ? 'full' : 'selected',
        ...(input.scope === 'selected' ? { symbols: input.symbols ?? [] } : {}),
        ...(input.universeVersion ? { universeVersion: input.universeVersion } : {}),
        strategyLanguage: input.strategyLanguage,
        strategySource: input.source,
        timeframe: input.timeframe,
        requestedBars: input.bars,
        ...(input.startTime === undefined ? {} : { startTime: input.startTime }),
        ...(input.endTime === undefined ? {} : { endTime: input.endTime }),
        ...(input.asOf === undefined ? {} : { asOf: input.asOf }),
      }),
      signal,
    }),
  );
  return {
    ...run,
    scope: run.scope ?? input.scope,
    timeframe: run.timeframe || input.timeframe,
    requestedBars: run.requestedBars || input.bars,
    universeVersion: run.universeVersion || input.universeVersion || null,
    startTime:
      run.startTime ||
      (input.startTime === undefined ? null : new Date(input.startTime).toISOString()),
    endTime:
      run.endTime || (input.endTime === undefined ? null : new Date(input.endTime).toISOString()),
    asOf: run.asOf || new Date(input.asOf ?? Date.now()).toISOString(),
  };
};

export const getBacktesterRun = async (runId: string, signal?: AbortSignal) =>
  normalizeRun(
    await authorizedRequestJson(`/api/backtester/runs/${encodeURIComponent(runId)}`, { signal }),
  );

export const cancelBacktesterRun = async (runId: string, signal?: AbortSignal) =>
  normalizeRun(
    await authorizedRequestJson(`/api/backtester/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
      signal,
    }),
  );

export const getBacktesterResults = async (
  runId: string,
  query: BacktesterResultsQuery,
  signal?: AbortSignal,
): Promise<BacktesterResultsPage> => {
  const limit = Math.min(100, Math.max(1, Math.floor(query.limit)));
  const params = new URLSearchParams({
    offset: String(Math.max(0, Math.floor(query.offset))),
    limit: String(limit),
  });
  if (query.query?.trim()) params.set('query', query.query.trim());
  if (query.status && query.status !== 'all') params.set('status', query.status);

  const payload = await authorizedRequestJson(
    `/api/backtester/runs/${encodeURIComponent(runId)}/results?${params}`,
    { signal },
  );
  const record = asRecord(payload);
  if (!record) throw new Error('The results endpoint returned an invalid payload.');
  const items = firstArray(record, ['items', 'rows', 'results'])
    .map(normalizeResultRow)
    .filter((item): item is BacktesterResultRow => item !== null)
    .slice(0, limit);

  return {
    items,
    total: readCount(record, ['total', 'count']),
    offset: readCount(record, ['offset']),
    limit: readCount(record, ['limit']) || limit,
    summary: normalizeSummary(record.summary),
    nextOffset: readNumber(record, ['nextOffset', 'next_offset']),
  };
};

export const getBacktesterTrades = async (
  runId: string,
  query: BacktesterTradesQuery,
  signal?: AbortSignal,
): Promise<BacktesterTradesPage> => {
  const limit = Math.min(100, Math.max(1, Math.floor(query.limit)));
  const params = new URLSearchParams({
    offset: String(Math.max(0, Math.floor(query.offset))),
    limit: String(limit),
  });
  if (query.query?.trim()) params.set('query', query.query.trim());
  if (query.sort) {
    params.set('sort', query.sort);
    params.set('direction', query.direction ?? 'asc');
  }

  const payload = await authorizedRequestJson(
    `/api/backtester/runs/${encodeURIComponent(runId)}/trades?${params}`,
    { signal },
  );
  const record = asRecord(payload);
  if (!record) throw new Error('The trades endpoint returned an invalid payload.');
  const items = firstArray(record, ['items', 'rows', 'trades'])
    .map(normalizeTradeRow)
    .filter((item): item is BacktesterTradeRow => item !== null)
    .slice(0, limit);

  return {
    items,
    total: readCount(record, ['total', 'count']),
    query: readString(record, ['query']),
    // Echo what was asked for when the service omits it, so a page never claims
    // to be in an order the caller did not request.
    sort: normalizeTradeSort(record.sort) ?? query.sort ?? null,
    direction: record.direction === 'desc' ? 'desc' : (query.direction ?? 'asc'),
    offset: readCount(record, ['offset']),
    limit: readCount(record, ['limit']) || limit,
    nextOffset: readNumber(record, ['nextOffset', 'next_offset']),
  };
};
