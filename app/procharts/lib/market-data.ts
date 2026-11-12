import { readApiErrorMessage } from '@/lib/api-error';
import type { MarketBreadthUniverseId } from '@/lib/market-breadth';
import { YAHOO_SEED_ASSET_CLASS } from '@/lib/marketCatalog';
import { logProjectEvent } from '@/lib/project-logger';
import type { TradingHours } from '@/lib/trading-hours';

// Client for the self-hosted market-data lake (services/market-data).
// `null` means the lake was not able to answer. Stock OHLCV callers fail closed;
// they never bypass persistence by serving a direct provider response.

const MARKET_DATA_URL = process.env.MARKET_DATA_URL?.replace(/\/+$/, '');
const LAKE_TIMEOUT_MS = Number(process.env.MARKET_DATA_TIMEOUT_MS ?? 14_000) || 14_000;

export type LakeVenue =
  | 'stocks'
  | 'indices'
  | 'forex'
  | 'commodities'
  | 'bonds'
  | 'stocks_extended';

const LAKE_VENUES: ReadonlySet<string> = new Set<LakeVenue>([
  'stocks',
  'indices',
  'forex',
  'commodities',
  'bonds',
  'stocks_extended',
]);

export const isLakeVenue = (value: string): value is LakeVenue => LAKE_VENUES.has(value);

// Every venue here reaches the same Yahoo upstream; the venue is a storage partition, not a
// provider choice. It has to be derivable from the symbol alone because four separate callers
// resolve it independently -- this route, the SSE stream, the MCP candle bridge and the Redis
// snapshot cache. Passing it as a request parameter from only one of them would split a series
// across two partitions: history under `forex`, live tail under `stocks`.
//
// The seed catalog is consulted first because the symbol shape cannot carry the answer: `=F` is
// shared by GC=F (a commodity) and ZN=F (a bond future), and DX-Y.NYB has no suffix at all.
// Anything unseeded keeps the original rule, so all ~12,690 equities and indices are unaffected.
//
// A US stock's extended-hours series is a partition of its own, `stocks_extended`. Only a caller
// that serves extended hours passes `extended`, after `effectiveTradingHours` has allowed it; the
// lake refuses the venue outright when it predates it, so a skewed deploy fails closed rather
// than serving regular bars as extended ones.
export function lakeVenueForSymbol(symbol: string): Exclude<LakeVenue, 'stocks_extended'>;
export function lakeVenueForSymbol(symbol: string, tradingHours: TradingHours): LakeVenue;
export function lakeVenueForSymbol(
  symbol: string,
  tradingHours: TradingHours = 'regular',
): LakeVenue {
  const venue =
    YAHOO_SEED_ASSET_CLASS.get(symbol.toUpperCase()) ??
    (symbol.startsWith('^') ? 'indices' : 'stocks');
  return tradingHours === 'extended' && venue === 'stocks' ? 'stocks_extended' : venue;
}

export interface LakeCandlesRequest {
  venue: LakeVenue;
  symbol: string;
  interval: string;
  limit: number;
  endTime?: number;
  startTime?: number;
  refreshTail?: boolean;
  allowPartial?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type LakeRefreshState = 'not-requested' | 'fresh' | 'degraded';

/**
 * Did this refresh actually observe the tail it claims?
 *
 * Two of the lake's verdicts are not proof, for different reasons. `fresh-unverified` is a
 * live refresh that completed without obtaining a single bar -- nothing failed, but nothing
 * was seen either. `deferred` never called upstream at all, because a concurrent request held
 * the tail-refresh claim; that is the routine outcome for a charted symbol, whose relay polls
 * on the same ten-second period the claim buckets use. `refresh` collapses both onto `fresh`
 * so an older app image cannot mistake either for a failure, which is why the verdict has to
 * be read off `tailState` here.
 *
 * Listed rather than excluded by a `!==` test, because the two arrived in separate changes and
 * the second would otherwise have silently counted as proof. An unrecognized verdict still
 * counts as proven, matching that collapse: an app that does not know a token must not brand a
 * series stale.
 *
 * This is not a judgement about the symbol. It says only whether a confirmation was earned,
 * so a caller may decline to re-date one without withholding the rows or the confirmed flag.
 */
const UNPROVEN_TAIL_STATES = new Set(['fresh-unverified', 'deferred']);

export const lakeTailRefreshWasProven = (result: {
  refresh: LakeRefreshState;
  tailState: string | null;
}): boolean =>
  result.refresh === 'fresh' &&
  (result.tailState === null || !UNPROVEN_TAIL_STATES.has(result.tailState));

export interface LakeCandlesResult {
  candles: unknown[];
  refresh: LakeRefreshState;
  /**
   * The lake's own verdict, verbatim and uninterpreted.
   *
   * `refresh` is a closed three-token union the lake collapses newer states onto, so that an
   * app image which predates them cannot mistake one for a failure. That collapse is what keeps
   * a mixed-version rollout safe, and it is also what makes the newer states invisible: a
   * `fresh-unverified` tail -- a live refresh that obtained no bars at all -- is indistinguishable
   * from a genuine one on `refresh` alone. This carries the distinction without giving it any
   * authority: it is echoed to the response for diagnosis, and exactly one thing reads it --
   * `lakeTailRefreshWasProven`, to avoid re-dating a confirmation the lake says it never made.
   * Nothing infers a delisting from it, which is the interpretation this field must not grow.
   */
  tailState: string | null;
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
  if (typeof venue !== 'string' || !isLakeVenue(venue) || typeof interval !== 'string' || !interval) {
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

const parseLakeRefreshState = (
  value: string | null,
  refreshRequested: boolean,
): LakeRefreshState => {
  if (value === 'fresh' || value === 'degraded' || value === 'not-requested') return value;
  // During a mixed-version rollout, an old lake does not send this header. A
  // refresh that cannot be proven fresh must not be advertised as live.
  return refreshRequested ? 'degraded' : 'not-requested';
};

const LAKE_CANDLES_FAILURE_LOG_INTERVAL_MS = 10 * 60_000;
const LAKE_CANDLES_FAILURE_LOG_MAX_KEYS = 500;
const lakeCandlesFailureLoggedAt = new Map<string, number>();

/**
 * Every caller only sees `null`, and /api/stocks answers it with a 502 that names no cause, so
 * without this line a lake that rejects or cannot serve a series is invisible. It is throttled
 * to one line per series and cause per ten minutes because the SSE relay polls each charted
 * series every ten seconds. Warn and error only: the stdio MCP bundle includes this module and
 * its stdout is the JSON-RPC channel.
 */
const logLakeCandlesFailure = (
  request: LakeCandlesRequest,
  upstreamStatus: number | null,
  lakeError: string,
) => {
  const key = [upstreamStatus, request.venue, request.symbol, request.interval, lakeError].join(
    '\u0000',
  );
  const now = Date.now();
  const loggedAt = lakeCandlesFailureLoggedAt.get(key);
  if (loggedAt !== undefined && now - loggedAt < LAKE_CANDLES_FAILURE_LOG_INTERVAL_MS) return;
  lakeCandlesFailureLoggedAt.delete(key);
  lakeCandlesFailureLoggedAt.set(key, now);
  if (lakeCandlesFailureLoggedAt.size > LAKE_CANDLES_FAILURE_LOG_MAX_KEYS) {
    const oldest = lakeCandlesFailureLoggedAt.keys().next().value;
    if (oldest !== undefined) lakeCandlesFailureLoggedAt.delete(oldest);
  }
  // A 4xx means the app sent a request the lake does not accept, which is a contract bug that
  // retrying cannot fix, not an outage.
  const level = upstreamStatus !== null && upstreamStatus < 500 ? 'error' : 'warn';
  logProjectEvent(level, 'lake_candles_failed', 'The market-data lake did not return candles.', {
    venue: request.venue,
    symbol: request.symbol,
    interval: request.interval,
    limit: request.limit,
    endTime: request.endTime,
    startTime: request.startTime,
    refreshTail: request.refreshTail === true,
    upstreamStatus,
    lakeError: lakeError.slice(0, 200),
  });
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
  if (request.allowPartial) url.searchParams.set('partial', 'true');

  try {
    const timeoutSignal = AbortSignal.timeout(request.timeoutMs ?? LAKE_TIMEOUT_MS);
    const response = await fetch(url, {
      cache: 'no-store',
      signal: request.signal ? AbortSignal.any([request.signal, timeoutSignal]) : timeoutSignal,
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      // A caller that cancelled its own read is not a lake failure.
      if (!request.signal?.aborted) {
        logLakeCandlesFailure(
          request,
          response.status,
          readApiErrorMessage(body, `HTTP ${response.status}`),
        );
      }
      return null;
    }
    const payload: unknown = await response.json();
    request.signal?.throwIfAborted();
    if (!Array.isArray(payload)) {
      logLakeCandlesFailure(request, response.status, 'The lake answered without a candle array.');
      return null;
    }
    return {
      candles: payload,
      refresh: parseLakeRefreshState(
        response.headers.get('x-market-data-refresh'),
        request.refreshTail === true,
      ),
      // Deliberately unvalidated: an allowlist here would have to be widened in lockstep with
      // the lake, which is the coupling `refresh` already pays for. Absent on an older lake.
      tailState: response.headers.get('x-market-data-tail-state'),
    };
  } catch (error) {
    request.signal?.throwIfAborted();
    logLakeCandlesFailure(
      request,
      null,
      error instanceof Error ? `${error.name}: ${error.message}` : 'The lake request failed.',
    );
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

export interface LakeBreadthRequest {
  /** Keys the lake's stored breadth; `symbols`, when sent, also updates that universe's list. */
  universe: MarketBreadthUniverseId;
  /** Lake (Yahoo-form) constituent tickers; left out when the screen is unavailable. */
  symbols?: string[];
  period: number;
  interval: string;
  limit: number;
  endTime: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LakeBreadthResult {
  /** Oldest-first [ms, open%, high%, low%, close%, 0] tuples. */
  candles: LakeCandleTuple[];
  requested: number;
  /** Constituents behind the newest candle, or null when there is none. */
  counted: number | null;
}

const isPercent = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;

/** Breadth is a percentage, so zero is a legitimate reading the price tuple parser rejects. */
export const parseLakeBreadthPayload = (payload: unknown): LakeBreadthResult | null => {
  if (!isRecord(payload) || !Array.isArray(payload.candles)) return null;
  const { requested, counted } = payload;
  if (!isPositiveSafeInteger(requested)) return null;
  if (counted !== null && (!isPositiveSafeInteger(counted) || counted > requested)) return null;

  const candles: LakeCandleTuple[] = [];
  let previousTime = 0;
  for (const value of payload.candles) {
    if (!Array.isArray(value) || value.length !== 6) return null;
    const [time, open, high, low, close, volume] = value;
    if (
      !isPositiveSafeInteger(time) ||
      time <= previousTime ||
      !isPercent(open) ||
      !isPercent(high) ||
      !isPercent(low) ||
      !isPercent(close) ||
      volume !== 0 ||
      high < Math.max(open, close) ||
      low > Math.min(open, close)
    ) {
      return null;
    }
    previousTime = time;
    candles.push([time, open, high, low, close, volume]);
  }
  if ((counted === null) !== (candles.length === 0)) return null;
  return { candles, requested, counted };
};

/** Percent-above-average candles for one constituent list, computed by the lake. */
export const fetchLakeBreadth = async (
  request: LakeBreadthRequest,
): Promise<LakeBreadthResult | null> => {
  request.signal?.throwIfAborted();
  if (!MARKET_DATA_URL) return null;

  try {
    const timeoutSignal = AbortSignal.timeout(request.timeoutMs ?? LAKE_TIMEOUT_MS);
    const universe = encodeURIComponent(request.universe);
    const response = await fetch(`${MARKET_DATA_URL}/breadth?universe=${universe}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // JSON.stringify drops an undefined `symbols`, so the lake reads its stored list.
      body: JSON.stringify({
        symbols: request.symbols,
        period: request.period,
        interval: request.interval,
        limit: request.limit,
        endTime: request.endTime,
      }),
      cache: 'no-store',
      signal: request.signal ? AbortSignal.any([request.signal, timeoutSignal]) : timeoutSignal,
    });
    if (!response.ok) return null;
    const parsed = parseLakeBreadthPayload((await response.json()) as unknown);
    request.signal?.throwIfAborted();
    return parsed && parsed.candles.length <= request.limit ? parsed : null;
  } catch {
    request.signal?.throwIfAborted();
    return null;
  }
};
