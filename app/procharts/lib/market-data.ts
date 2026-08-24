// Client for the self-hosted market-data lake (services/market-data).
// `null` means the lake was not able to answer. Stock OHLCV callers fail closed;
// they never bypass persistence by serving a direct provider response.

import {
  MACD_FOUR_BAR_DIVERGENCE_ALGORITHM_VERSION,
  MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS,
} from '../../../packages/proscript/src/macd-four-bar-divergence.ts';
import { isScannerMacdDivergenceTimeframe, type ScannerMacdDivergenceTimeframe } from './scanner';

const MARKET_DATA_URL = process.env.MARKET_DATA_URL?.replace(/\/+$/, '');
const LAKE_TIMEOUT_MS = Number(process.env.MARKET_DATA_TIMEOUT_MS ?? 14_000) || 14_000;
const MACD_DIVERGENCE_SCREEN_TIMEOUT_MS =
  Number(process.env.MARKET_DATA_MACD_SCREEN_TIMEOUT_MS ?? 120_000) || 120_000;

export type LakeVenue = 'stocks' | 'indices';

// Indices reach the same Yahoo/Alpaca upstreams as stocks; the caret prefix
// (^GSPC) is the only reliable index signal available at the API boundary.
export const lakeVenueForSymbol = (symbol: string): LakeVenue =>
  symbol.startsWith('^') ? 'indices' : 'stocks';

export interface LakeCandlesRequest {
  venue: LakeVenue;
  symbol: string;
  interval: string;
  limit: number;
  endTime?: number;
  startTime?: number;
  refreshTail?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type LakeRefreshState = 'not-requested' | 'fresh' | 'degraded';

export interface LakeCandlesResult {
  candles: unknown[];
  refresh: LakeRefreshState;
}

export type LakeCandleTuple = [number, number, number, number, number, number];

export interface LakeCandleBatchRequest {
  venue: LakeVenue;
  symbols: string[];
  interval: string;
  limit: number;
  endTime?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LakeCandleBatchSeries {
  symbol: string;
  latestTime: number | null;
  candles: LakeCandleTuple[];
}

export interface LakeCandleBatchResult {
  venue: LakeVenue;
  interval: string;
  asOf: number | null;
  coverage: number;
  requested: number;
  series: LakeCandleBatchSeries[];
}

export interface LakeMacdDivergenceScreenRequest {
  timeframe: ScannerMacdDivergenceTimeframe;
  endTime?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type LakeMacdDivergenceScreenValue = -1 | 0 | 1;

export interface LakeMacdDivergenceScreenResult {
  schemaVersion: 1;
  algorithmVersion: typeof MACD_FOUR_BAR_DIVERGENCE_ALGORITHM_VERSION;
  scanComplete: true;
  timeframe: ScannerMacdDivergenceTimeframe;
  historyBars: typeof MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS;
  settledEndTime: number;
  candleRevision: number;
  asOf: number | null;
  diagnosticAsOf: number | null;
  universe: { version: string; hash: string; total: number };
  coverage: {
    withHistory: number;
    insufficientBars: number;
    stale: number;
    eligible: number;
    atAsOf: number;
    evaluated: number;
    failed: 0;
  };
  values: Array<[symbol: string, value: LakeMacdDivergenceScreenValue]>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const isNonNegativeSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const parseLakeCandleTuple = (value: unknown): LakeCandleTuple | null => {
  if (!Array.isArray(value) || value.length !== 6) return null;
  const [time, open, high, low, close, volume] = value;
  if (
    !Number.isSafeInteger(time) ||
    time <= 0 ||
    typeof open !== 'number' ||
    !Number.isFinite(open) ||
    open <= 0 ||
    typeof high !== 'number' ||
    !Number.isFinite(high) ||
    high <= 0 ||
    typeof low !== 'number' ||
    !Number.isFinite(low) ||
    low <= 0 ||
    typeof close !== 'number' ||
    !Number.isFinite(close) ||
    close <= 0 ||
    typeof volume !== 'number' ||
    !Number.isFinite(volume) ||
    volume < 0 ||
    high < Math.max(open, close) ||
    low > Math.min(open, close)
  ) {
    return null;
  }
  return [time, open, high, low, close, volume];
};

/** Strict mixed-version boundary for the internal canonical candle batch endpoint. */
export const parseLakeCandleBatchPayload = (payload: unknown): LakeCandleBatchResult | null => {
  if (!isRecord(payload) || !Array.isArray(payload.series)) return null;
  const venue = payload.venue;
  const interval = payload.interval;
  const asOf = payload.asOf;
  const coverage = payload.coverage;
  const requested = payload.requested;
  if ((venue !== 'stocks' && venue !== 'indices') || typeof interval !== 'string' || !interval) {
    return null;
  }
  if (asOf !== null && !isPositiveSafeInteger(asOf)) return null;
  if (
    !isNonNegativeSafeInteger(coverage) ||
    !isNonNegativeSafeInteger(requested) ||
    coverage > requested
  ) {
    return null;
  }

  const seen = new Set<string>();
  const series: LakeCandleBatchSeries[] = [];
  for (const value of payload.series) {
    if (!isRecord(value) || typeof value.symbol !== 'string' || !Array.isArray(value.candles)) {
      return null;
    }
    const symbol = value.symbol;
    const latestTime = value.latestTime;
    if (
      !symbol ||
      seen.has(symbol) ||
      (latestTime !== null && !isPositiveSafeInteger(latestTime))
    ) {
      return null;
    }
    const candles: LakeCandleTuple[] = [];
    let previousTime = 0;
    for (const rawCandle of value.candles) {
      const candle = parseLakeCandleTuple(rawCandle);
      if (!candle || candle[0] <= previousTime) return null;
      previousTime = candle[0];
      candles.push(candle);
    }
    const actualLatestTime = candles.at(-1)?.[0] ?? null;
    if (actualLatestTime !== latestTime || (asOf === null && actualLatestTime !== null)) {
      return null;
    }
    seen.add(symbol);
    series.push({ symbol, latestTime, candles });
  }

  const actualCoverage =
    asOf === null
      ? 0
      : series.reduce((count, value) => count + (value.latestTime === asOf ? 1 : 0), 0);
  if (
    series.length !== requested ||
    coverage !== actualCoverage ||
    (asOf === null && coverage !== 0) ||
    (asOf !== null && coverage === 0)
  ) {
    return null;
  }
  return {
    venue,
    interval,
    asOf,
    coverage,
    requested,
    series,
  };
};

export const isLakeCandleBatchResultForRequest = (
  result: LakeCandleBatchResult,
  request: Pick<LakeCandleBatchRequest, 'venue' | 'symbols' | 'interval' | 'limit'>,
): boolean =>
  result.venue === request.venue &&
  result.interval === request.interval &&
  result.requested === request.symbols.length &&
  result.series.every(
    (series, index) =>
      series.symbol === request.symbols[index] && series.candles.length <= request.limit,
  );

const MACD_SCREEN_SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.^-]{0,29}$/;

/** Strict boundary for the compact, complete market-data-side MACD screen. */
export const parseLakeMacdDivergenceScreenPayload = (
  payload: unknown,
): LakeMacdDivergenceScreenResult | null => {
  if (
    !isRecord(payload) ||
    payload.schemaVersion !== 1 ||
    payload.algorithmVersion !== MACD_FOUR_BAR_DIVERGENCE_ALGORITHM_VERSION ||
    payload.scanComplete !== true ||
    typeof payload.timeframe !== 'string' ||
    !isScannerMacdDivergenceTimeframe(payload.timeframe) ||
    payload.historyBars !== MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS ||
    !isPositiveSafeInteger(payload.settledEndTime) ||
    !isNonNegativeSafeInteger(payload.candleRevision) ||
    (payload.asOf !== null && !isPositiveSafeInteger(payload.asOf)) ||
    (payload.diagnosticAsOf !== null && !isPositiveSafeInteger(payload.diagnosticAsOf)) ||
    !isRecord(payload.universe) ||
    typeof payload.universe.version !== 'string' ||
    !payload.universe.version ||
    typeof payload.universe.hash !== 'string' ||
    !payload.universe.hash ||
    !isPositiveSafeInteger(payload.universe.total) ||
    !isRecord(payload.coverage) ||
    !Array.isArray(payload.values)
  ) {
    return null;
  }
  if (
    (payload.asOf !== null && payload.asOf > payload.settledEndTime) ||
    (payload.diagnosticAsOf !== null && payload.diagnosticAsOf > payload.settledEndTime)
  ) {
    return null;
  }

  const coverage = payload.coverage;
  if (
    !isNonNegativeSafeInteger(coverage.withHistory) ||
    !isNonNegativeSafeInteger(coverage.insufficientBars) ||
    !isNonNegativeSafeInteger(coverage.stale) ||
    !isNonNegativeSafeInteger(coverage.eligible) ||
    !isNonNegativeSafeInteger(coverage.atAsOf) ||
    !isNonNegativeSafeInteger(coverage.evaluated) ||
    coverage.failed !== 0
  ) {
    return null;
  }
  if (
    coverage.withHistory > payload.universe.total ||
    coverage.insufficientBars + coverage.stale + coverage.eligible !== coverage.withHistory ||
    coverage.atAsOf > coverage.eligible ||
    coverage.evaluated < coverage.atAsOf ||
    coverage.evaluated > coverage.eligible ||
    payload.values.length !== coverage.evaluated ||
    (payload.asOf === null && (coverage.atAsOf !== 0 || coverage.evaluated !== 0)) ||
    (payload.asOf !== null && coverage.atAsOf === 0)
  ) {
    return null;
  }

  const seen = new Set<string>();
  const values: Array<[string, LakeMacdDivergenceScreenValue]> = [];
  for (const pair of payload.values) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const [symbol, value] = pair;
    if (
      typeof symbol !== 'string' ||
      !MACD_SCREEN_SYMBOL_PATTERN.test(symbol) ||
      seen.has(symbol) ||
      (value !== -1 && value !== 0 && value !== 1)
    ) {
      return null;
    }
    seen.add(symbol);
    values.push([symbol, value]);
  }

  return {
    schemaVersion: 1,
    algorithmVersion: MACD_FOUR_BAR_DIVERGENCE_ALGORITHM_VERSION,
    scanComplete: true,
    timeframe: payload.timeframe as ScannerMacdDivergenceTimeframe,
    historyBars: MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS,
    settledEndTime: payload.settledEndTime,
    candleRevision: payload.candleRevision,
    asOf: payload.asOf,
    diagnosticAsOf: payload.diagnosticAsOf,
    universe: {
      version: payload.universe.version,
      hash: payload.universe.hash,
      total: payload.universe.total,
    },
    coverage: {
      withHistory: coverage.withHistory,
      insufficientBars: coverage.insufficientBars,
      stale: coverage.stale,
      eligible: coverage.eligible,
      atAsOf: coverage.atAsOf,
      evaluated: coverage.evaluated,
      failed: 0,
    },
    values,
  };
};

export const isLakeMacdDivergenceScreenResultForRequest = (
  result: LakeMacdDivergenceScreenResult,
  request: Pick<LakeMacdDivergenceScreenRequest, 'timeframe' | 'endTime'>,
): boolean =>
  result.timeframe === request.timeframe &&
  (request.endTime === undefined || result.settledEndTime <= request.endTime);

const parseLakeRefreshState = (
  value: string | null,
  refreshRequested: boolean,
): LakeRefreshState => {
  if (value === 'fresh' || value === 'degraded' || value === 'not-requested') return value;
  // During a mixed-version rollout, an old lake does not send this header. A
  // refresh that cannot be proven fresh must not be advertised as live.
  return refreshRequested ? 'degraded' : 'not-requested';
};

export const fetchLakeCandlesResult = async (
  request: LakeCandlesRequest,
): Promise<LakeCandlesResult | null> => {
  request.signal?.throwIfAborted();
  if (!MARKET_DATA_URL) return null;

  const url = new URL(`${MARKET_DATA_URL}/candles`);
  url.searchParams.set('venue', request.venue);
  url.searchParams.set('symbol', request.symbol);
  url.searchParams.set('interval', request.interval);
  url.searchParams.set('limit', String(request.limit));
  if (request.endTime !== undefined) url.searchParams.set('endTime', String(request.endTime));
  if (request.startTime !== undefined) url.searchParams.set('startTime', String(request.startTime));
  if (request.refreshTail) url.searchParams.set('refreshTail', 'true');

  try {
    const timeoutSignal = AbortSignal.timeout(request.timeoutMs ?? LAKE_TIMEOUT_MS);
    const response = await fetch(url, {
      cache: 'no-store',
      signal: request.signal ? AbortSignal.any([request.signal, timeoutSignal]) : timeoutSignal,
    });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    request.signal?.throwIfAborted();
    if (!Array.isArray(payload)) return null;
    return {
      candles: payload,
      refresh: parseLakeRefreshState(
        response.headers.get('x-market-data-refresh'),
        request.refreshTail === true,
      ),
    };
  } catch {
    request.signal?.throwIfAborted();
    return null;
  }
};

// Returns the lake's oldest-first [ms, o, h, l, c, v] tuples, or null when the
// lake is unconfigured, unreachable, too slow, or answered with an error.
export const fetchLakeCandles = async (request: LakeCandlesRequest): Promise<unknown[] | null> =>
  (await fetchLakeCandlesResult(request))?.candles ?? null;

/** One bounded canonical tail read for a scanner cohort; never falls back to a provider. */
export const fetchLakeCandleBatchResult = async (
  request: LakeCandleBatchRequest,
): Promise<LakeCandleBatchResult | null> => {
  request.signal?.throwIfAborted();
  if (!MARKET_DATA_URL) return null;

  try {
    const timeoutSignal = AbortSignal.timeout(request.timeoutMs ?? LAKE_TIMEOUT_MS);
    const response = await fetch(`${MARKET_DATA_URL}/candles/batch/v2`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        venue: request.venue,
        symbols: request.symbols,
        interval: request.interval,
        limit: request.limit,
        endTime: request.endTime ?? Date.now(),
      }),
      cache: 'no-store',
      signal: request.signal ? AbortSignal.any([request.signal, timeoutSignal]) : timeoutSignal,
    });
    if (!response.ok) return null;
    const parsed = parseLakeCandleBatchPayload((await response.json()) as unknown);
    request.signal?.throwIfAborted();
    if (!parsed || !isLakeCandleBatchResultForRequest(parsed, request)) {
      return null;
    }
    return parsed;
  } catch {
    request.signal?.throwIfAborted();
    return null;
  }
};

/** One compact full-universe calculation; candle histories never cross into the Next process. */
export const fetchLakeMacdDivergenceScreenResult = async (
  request: LakeMacdDivergenceScreenRequest,
): Promise<LakeMacdDivergenceScreenResult | null> => {
  request.signal?.throwIfAborted();
  if (!MARKET_DATA_URL) return null;
  const endTime = request.endTime ?? Date.now();

  try {
    const timeoutSignal = AbortSignal.timeout(
      request.timeoutMs ?? MACD_DIVERGENCE_SCREEN_TIMEOUT_MS,
    );
    const response = await fetch(`${MARKET_DATA_URL}/screens/macd-divergence`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ timeframe: request.timeframe, endTime }),
      cache: 'no-store',
      signal: request.signal ? AbortSignal.any([request.signal, timeoutSignal]) : timeoutSignal,
    });
    if (!response.ok) return null;
    const parsed = parseLakeMacdDivergenceScreenPayload((await response.json()) as unknown);
    request.signal?.throwIfAborted();
    if (
      !parsed ||
      !isLakeMacdDivergenceScreenResultForRequest(parsed, {
        timeframe: request.timeframe,
        endTime,
      })
    ) {
      return null;
    }
    return parsed;
  } catch {
    request.signal?.throwIfAborted();
    return null;
  }
};
