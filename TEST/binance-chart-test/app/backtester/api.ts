export type BacktesterScope = 'selected' | 'all';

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

export interface BacktesterSummary {
  profitable: number;
  capitalWeightedReturnPercent: number;
  medianReturnPercent: number;
  worstDrawdownPercent: number;
  totalTrades: number;
  winRatePercent: number;
  profitFactor: number | null;
}

export interface BacktesterRun {
  id: string;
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
  asOf: string | null;
  universeVersion: string | null;
}

export interface CreateBacktesterRunInput {
  requestId: string;
  scope: BacktesterScope;
  symbols?: string[];
  timeframe: string;
  bars: number;
  source: string;
  universeVersion?: string;
  asOf: number;
}

export class BacktesterApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'BacktesterApiError';
    this.status = status;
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
  const profitFactorState = readString(record, [
    'profitFactorState',
    'profit_factor_state',
  ]).toLowerCase();
  const profitFactor =
    profitFactorState === 'infinite'
      ? Number.POSITIVE_INFINITY
      : profitFactorState === 'undefined'
        ? null
        : readNumber(record, ['profitFactor', 'profit_factor']);
  return {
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
    profitFactor,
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

const normalizeRun = (payload: unknown): BacktesterRun => {
  const payloadRecord = asRecord(payload);
  if (!payloadRecord) throw new Error('The backtester returned an invalid run payload.');
  const record = firstRecord(payloadRecord, ['run', 'job']);
  const id =
    readString(record, ['id', 'runId', 'run_id']) ||
    readString(payloadRecord, ['id', 'runId', 'run_id']);
  if (!id) throw new Error('The backtester did not return a run id.');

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
  return {
    symbol,
    name: readString(record, ['name', 'companyName', 'company_name', 'description'], symbol),
    exchange: readString(record, ['exchange', 'market', 'venue'], 'US'),
    ...(type ? { type } : {}),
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

const errorMessageFromPayload = (payload: unknown, fallback: string) => {
  const record = asRecord(payload);
  if (!record) return fallback;
  return readString(record, ['error', 'message', 'detail'], fallback);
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
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new BacktesterApiError(
      errorMessageFromPayload(payload, `Backtester request failed (${response.status}).`),
      response.status,
    );
  }
  return payload;
};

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

export const createBacktesterRun = async (
  input: CreateBacktesterRunInput,
  signal?: AbortSignal,
) => {
  const run = normalizeRun(
    await requestJson('/api/backtester/runs', {
      method: 'POST',
      body: JSON.stringify({
        requestId: input.requestId,
        scope: input.scope === 'all' ? 'full' : 'selected',
        ...(input.scope === 'selected' ? { symbols: input.symbols ?? [] } : {}),
        ...(input.universeVersion ? { universeVersion: input.universeVersion } : {}),
        strategySource: input.source,
        timeframe: input.timeframe,
        requestedBars: input.bars,
        asOf: input.asOf,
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
    asOf: run.asOf || new Date(input.asOf).toISOString(),
  };
};

export const getBacktesterRun = async (runId: string, signal?: AbortSignal) =>
  normalizeRun(await requestJson(`/api/backtester/runs/${encodeURIComponent(runId)}`, { signal }));

export const cancelBacktesterRun = async (runId: string, signal?: AbortSignal) =>
  normalizeRun(
    await requestJson(`/api/backtester/runs/${encodeURIComponent(runId)}/cancel`, {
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

  const payload = await requestJson(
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
