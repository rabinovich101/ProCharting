import http from 'node:http';
import { pipeline } from 'node:stream/promises';
import {
  acceptsOperationsToken,
  readBacktestHealth,
  type BacktestWorkerHealth,
} from './backtest-health.ts';
import {
  BACKTEST_MAX_PAGE_SIZE,
  BacktestCapacityError,
  BacktestConflictError,
  BacktestDependencyError,
  BacktestNotFoundError,
  BacktestValidationError,
  createBacktestApi,
  isBacktestResultSort,
  isBacktestTradeSort,
  type BacktestApi,
  type BacktestResultStatus,
  type BacktestSortDirection,
} from './backtests.ts';
import type { BacktestExportFormat } from './backtest-export.ts';
import {
  clearSeriesUnavailable,
  healthCheck,
  selectBestCoveredCandleTime,
  selectLatestCandlesForSymbols,
  upsertCandles,
  type Db,
} from './db.ts';
import {
  BREADTH_LIVE_READ_TIMEOUT_MS,
  BREADTH_MAX_BODY_BYTES,
  BREADTH_MAX_IN_FLIGHT,
  BREADTH_UNBUILT_LIVE_MAX_ROWS,
  BREADTH_UNIVERSES,
  BREADTH_UNIVERSE_MAX_BODY_BYTES,
  BreadthValidationError,
  breadthLookbackSessions,
  buildBreadthPayload,
  isBreadthUniverseId,
  parseBreadthRequest,
  readBreadthPayload,
  readBreadthStatus,
  readStoredBreadth,
  recordBreadthMembership,
  type BreadthPayload,
  type BreadthRequest,
  type BreadthUniverseId,
} from './breadth.ts';
import { runBreadthTransaction } from './breadth-worker.ts';
import { getLakeCandles } from './gapfill.ts';
import { isInterval, type Interval } from './intervals.ts';
import { settledCandleBatchEndTime } from './candle-batch-settlement.ts';
import { config } from './config.ts';
import {
  EXTENDED_HOURS_VENUE,
  dedupeAndSort,
  isVenue,
  toTuple,
  validateCandle,
  venueAllowsNonPositivePrices,
  venueSupportsInterval,
  type Candle,
  type CandleTuple,
  type Venue,
} from './types.ts';
import {
  PythonRunnerUnavailableError,
  PythonStrategyValidationError,
  type PythonIndicatorCompiler,
} from './python-runner.ts';
import { loadBacktestUniverse } from './universe.ts';
import { YAHOO_SYMBOL_PATTERN } from './upstream/stocks.ts';
import {
  ProScriptScreenValidationError,
  createProScriptScreenApi,
  type ProScriptScreenApi,
  type ProScriptScreenInput,
} from './proscript-screen.ts';

const MAX_BODY_BYTES = 25 * 1024 * 1024;
export const BACKTEST_CREATE_MAX_BODY_BYTES = 128 * 1024;
export const PROSCRIPT_SCREEN_MAX_BODY_BYTES = 256 * 1024;
export const INDICATOR_COMPILE_MAX_BODY_BYTES = 64 * 1024;
export const CANDLE_BATCH_MAX_BODY_BYTES = 64 * 1024;
export const CANDLE_BATCH_MAX_SYMBOLS = 200;
export const CANDLE_BATCH_MAX_BARS = 500;
export const CANDLE_BATCH_MAX_WORK = 50_000;
export const CANDLE_BATCH_MAX_IN_FLIGHT = 4;
let candleBatchesInFlight = 0;
const candleBatchReads = new WeakMap<Db, Map<string, Promise<unknown>>>();
let breadthReadsInFlight = 0;
const breadthReads = new WeakMap<Db, Map<string, Promise<BreadthPayload>>>();
const universeBreadthReads = new WeakMap<Db, Map<string, Promise<UniverseBreadthOutcome>>>();
const PROSCRIPT_SCREEN_MAX_IN_FLIGHT = 2;
let proscriptScreensInFlight = 0;
// The runner admits four concurrent compiles and answers 503 beyond that. Stay
// under it here so a burst is shed at this edge with a message the app can show,
// rather than as an opaque upstream failure.
const INDICATOR_COMPILE_MAX_IN_FLIGHT = 2;
let indicatorCompilesInFlight = 0;
const MAX_INGEST_ROWS = 50_000;
const TIME_PARAM_PATTERN = /^\d{10,16}$/;
const BACKTEST_QUERY_MAX_LENGTH = 64;

const sendJson = (
  res: http.ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

class RequestBodyTooLargeError extends Error {}
class CandleBatchValidationError extends Error {}

const readBody = (request: http.IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const declaredLength = request.headers['content-length'];
    if (
      typeof declaredLength === 'string' &&
      /^\d+$/.test(declaredLength) &&
      BigInt(declaredLength) > maxBytes
    ) {
      request.resume();
      reject(new RequestBodyTooLargeError('Request body too large.'));
      return;
    }
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        request.removeAllListeners('data');
        request.resume();
        reject(new RequestBodyTooLargeError('Request body too large.'));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });

const createDisconnectSignal = (
  request: http.IncomingMessage,
  res: http.ServerResponse,
): AbortSignal => {
  const controller = new AbortController();
  const abort = (): void => {
    if (!controller.signal.aborted) controller.abort();
  };

  request.once('aborted', abort);
  request.once('error', abort);
  res.once('close', () => {
    if (!res.writableEnded) abort();
  });
  return controller.signal;
};

/**
 * GET /candles takes any positive millisecond time, the same rule as the app's
 * /api/stocks `parseEndTime`. Its history pagers send `firstBar - 1`, and every listing older
 * than 1970 is stored from 1970-01-02 (Yahoo's period1 is clamped to 0), so their last page
 * asks for a 9-digit endTime. The 10-digit floor this used to share with the batch route
 * rejected that page, and S/R Vol and SNR then dropped the whole history for IBM, KO, GE and
 * every other pre-1970 listing.
 */
const parseTimeParam = (value: string | null, name: string): number | undefined => {
  if (value === null) return undefined;
  const time = /^\d{1,16}$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(time) || time <= 0) throw new Error(`Invalid ${name}.`);
  return time;
};

const parsePageInteger = (
  value: string | null,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number => {
  if (value === null || value === '') return fallback;
  if (!/^\d+$/.test(value)) throw new BacktestValidationError(`${name} must be an integer.`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new BacktestValidationError(`${name} must be from ${minimum} to ${maximum}.`);
  }
  return parsed;
};

const sendBacktestError = (res: http.ServerResponse, error: unknown): void => {
  if (error instanceof BacktestValidationError) return sendJson(res, 400, { error: error.message });
  if (error instanceof BacktestNotFoundError) return sendJson(res, 404, { error: error.message });
  if (error instanceof BacktestConflictError) return sendJson(res, 409, { error: error.message });
  if (error instanceof BacktestCapacityError) {
    return sendJson(res, 429, { error: error.message }, { 'retry-after': '30' });
  }
  if (error instanceof BacktestDependencyError) {
    return sendJson(res, 503, { error: error.message }, { 'retry-after': '30' });
  }
  console.error('[market-data] backtest request failed:', error);
  return sendJson(res, 500, { error: 'Backtest request failed.' });
};

interface CandleBatchRequest {
  venue: Venue;
  symbols: string[];
  interval: Interval;
  limit: number;
  endTime: number;
}

/** What `readCandleBatchPayload` answers a `CandleBatchRequest` with. */
interface CandleBatchPayload {
  venue: Venue;
  interval: Interval;
  asOf: number | null;
  coverage: number;
  requested: number;
  series: { symbol: string; latestTime: number | null; candles: CandleTuple[] }[];
}

const CANDLE_BATCH_FIELDS = new Set(['venue', 'symbols', 'interval', 'limit', 'endTime']);

const parseCandleBatchRequest = (value: unknown): CandleBatchRequest => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new CandleBatchValidationError('Expected a JSON object.');
  }
  const body = value as Record<string, unknown>;
  const unknownField = Object.keys(body).find((field) => !CANDLE_BATCH_FIELDS.has(field));
  if (unknownField) {
    throw new CandleBatchValidationError(`Unknown field: ${unknownField}.`);
  }

  if (typeof body.venue !== 'string' || !isVenue(body.venue)) {
    throw new CandleBatchValidationError(`Invalid venue "${String(body.venue ?? '')}".`);
  }
  if (typeof body.interval !== 'string' || !isInterval(body.interval)) {
    throw new CandleBatchValidationError(`Invalid interval "${String(body.interval ?? '')}".`);
  }
  if (!venueSupportsInterval(body.venue, body.interval)) {
    throw new CandleBatchValidationError(`Venue "${body.venue}" has no ${body.interval} series.`);
  }
  // The batch settlement cutoff follows the regular session, so it would end an extended series
  // at the 16:00 close. Nothing reads extended hours in batches.
  if (body.venue === EXTENDED_HOURS_VENUE) {
    throw new CandleBatchValidationError(`Venue "${body.venue}" has no batch reads.`);
  }
  if (!Array.isArray(body.symbols)) {
    throw new CandleBatchValidationError('symbols must be an array.');
  }
  if (body.symbols.length < 1 || body.symbols.length > CANDLE_BATCH_MAX_SYMBOLS) {
    throw new CandleBatchValidationError(
      `symbols must contain 1 to ${CANDLE_BATCH_MAX_SYMBOLS} unique symbols.`,
    );
  }

  const symbols: string[] = [];
  const seen = new Set<string>();
  for (const rawSymbol of body.symbols) {
    if (typeof rawSymbol !== 'string') {
      throw new CandleBatchValidationError('Every symbol must be a string.');
    }
    const symbol = rawSymbol.trim().toUpperCase();
    if (!YAHOO_SYMBOL_PATTERN.test(symbol)) {
      throw new CandleBatchValidationError(`Invalid symbol "${symbol}".`);
    }
    if (seen.has(symbol)) {
      throw new CandleBatchValidationError(`Duplicate symbol "${symbol}".`);
    }
    seen.add(symbol);
    symbols.push(symbol);
  }

  if (
    !Number.isSafeInteger(body.limit) ||
    (body.limit as number) < 1 ||
    (body.limit as number) > CANDLE_BATCH_MAX_BARS
  ) {
    throw new CandleBatchValidationError(
      `limit must be an integer from 1 to ${CANDLE_BATCH_MAX_BARS}.`,
    );
  }
  if (symbols.length * (body.limit as number) > CANDLE_BATCH_MAX_WORK) {
    throw new CandleBatchValidationError(
      `symbols × limit must not exceed ${CANDLE_BATCH_MAX_WORK.toLocaleString('en-US')} candle rows.`,
    );
  }
  if (!Number.isSafeInteger(body.endTime) || !TIME_PARAM_PATTERN.test(String(body.endTime))) {
    throw new CandleBatchValidationError('Invalid endTime.');
  }

  return {
    venue: body.venue,
    symbols,
    interval: body.interval,
    limit: body.limit as number,
    endTime: body.endTime as number,
  };
};

const sendCandleBatchJson = (res: http.ServerResponse, status: number, body: unknown): void =>
  sendJson(res, status, body, { 'cache-control': 'private, no-store' });

const readCandleBatchPayload = async (
  db: Db,
  batch: CandleBatchRequest,
  settledEndTime: number,
  preserveLatestTails: boolean,
): Promise<CandleBatchPayload> => {
  if (!preserveLatestTails) {
    const bestCovered = await selectBestCoveredCandleTime(
      db,
      batch.venue,
      batch.symbols,
      batch.interval,
      settledEndTime,
    );
    if (bestCovered === null) {
      return {
        venue: batch.venue,
        interval: batch.interval,
        asOf: null,
        coverage: 0,
        requested: batch.symbols.length,
        series: batch.symbols.map((symbol) => ({ symbol, latestTime: null, candles: [] })),
      };
    }

    const loaded = await selectLatestCandlesForSymbols(
      db,
      batch.venue,
      batch.symbols,
      batch.interval,
      bestCovered.time,
      batch.limit,
    );
    const coverage = loaded.reduce(
      (count, series) => count + (series.candles.at(-1)?.time === bestCovered.time ? 1 : 0),
      0,
    );
    return {
      venue: batch.venue,
      interval: batch.interval,
      asOf: bestCovered.time,
      coverage,
      requested: batch.symbols.length,
      series: loaded.map(({ symbol, candles }) => ({
        symbol,
        latestTime: candles.at(-1)?.time ?? null,
        candles: candles.map(toTuple),
      })),
    };
  }

  const loaded = await selectLatestCandlesForSymbols(
    db,
    batch.venue,
    batch.symbols,
    batch.interval,
    settledEndTime,
    batch.limit,
  );
  const coverageByTime = new Map<number, number>();
  for (const series of loaded) {
    const latestTime = series.candles.at(-1)?.time;
    if (latestTime !== undefined) {
      coverageByTime.set(latestTime, (coverageByTime.get(latestTime) ?? 0) + 1);
    }
  }
  let asOf: number | null = null;
  let bestCoverage = 0;
  for (const [time, candidateCoverage] of coverageByTime) {
    if (
      candidateCoverage > bestCoverage ||
      (candidateCoverage === bestCoverage && time > (asOf ?? 0))
    ) {
      asOf = time;
      bestCoverage = candidateCoverage;
    }
  }
  const coverage =
    asOf === null
      ? 0
      : loaded.reduce((count, value) => count + (value.candles.at(-1)?.time === asOf ? 1 : 0), 0);
  return {
    venue: batch.venue,
    interval: batch.interval,
    asOf,
    coverage,
    requested: batch.symbols.length,
    series: loaded.map(({ symbol, candles }) => ({
      symbol,
      latestTime: candles.at(-1)?.time ?? null,
      candles: candles.map(toTuple),
    })),
  };
};

const handleCandleBatch = async (
  db: Db,
  request: http.IncomingMessage,
  res: http.ServerResponse,
  signal: AbortSignal,
  preserveLatestTails = false,
): Promise<void> => {
  let batch: CandleBatchRequest;
  try {
    const raw = await readBody(request, CANDLE_BATCH_MAX_BODY_BYTES);
    batch = parseCandleBatchRequest(JSON.parse(raw) as unknown);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return sendCandleBatchJson(res, 413, {
        error: `Candle batch requests are limited to ${CANDLE_BATCH_MAX_BODY_BYTES.toLocaleString('en-US')} bytes.`,
      });
    }
    if (error instanceof CandleBatchValidationError) {
      return sendCandleBatchJson(res, 400, { error: error.message });
    }
    return sendCandleBatchJson(res, 400, { error: 'Invalid JSON body.' });
  }

  try {
    signal.throwIfAborted();
    const settledEndTime = settledCandleBatchEndTime(batch.interval, batch.endTime, Date.now());
    const key = JSON.stringify({
      version: preserveLatestTails ? 2 : 1,
      ...batch,
      endTime: settledEndTime,
    });
    let reads = candleBatchReads.get(db);
    if (!reads) {
      reads = new Map();
      candleBatchReads.set(db, reads);
    }
    let reading = reads.get(key);
    if (!reading) {
      if (candleBatchesInFlight >= CANDLE_BATCH_MAX_IN_FLIGHT) {
        return sendJson(
          res,
          429,
          { error: 'The candle batch reader is busy. Retry shortly.' },
          { 'cache-control': 'private, no-store', 'retry-after': '2' },
        );
      }
      candleBatchesInFlight += 1;
      reading = readCandleBatchPayload(db, batch, settledEndTime, preserveLatestTails).finally(
        () => {
          candleBatchesInFlight -= 1;
          reads?.delete(key);
        },
      );
      reads.set(key, reading);
    }
    const payload = await reading;
    signal.throwIfAborted();
    return sendCandleBatchJson(res, 200, payload);
  } catch (error) {
    if (signal.aborted) return;
    console.error('[market-data] candle batch read failed:', error);
    return sendCandleBatchJson(res, 502, { error: 'Failed to read candle batch.' });
  }
};

/** What a universe request answers once its stored row has been read. */
type UniverseBreadthOutcome =
  | { kind: 'stored'; payload: BreadthPayload }
  | { kind: 'unavailable' }
  | { kind: 'preparing' }
  | { kind: 'live' };

/**
 * Reads a universe's stored sessions and registers the list the request carries. Until the
 * first build commits, a universe the live read can answer (at most
 * `BREADTH_UNBUILT_LIVE_MAX_ROWS` rows and no history rule) falls through to it; any other waits
 * for the worker.
 */
const readUniverseBreadth = async (
  db: Db,
  breadth: BreadthRequest,
  universe: BreadthUniverseId,
): Promise<UniverseBreadthOutcome> => {
  const stored = await readStoredBreadth(db, universe, breadth);
  if (breadth.symbols.length > 0) {
    await recordBreadthMembership(db, universe, breadth.symbols, stored);
  }
  if (stored?.built) {
    return {
      kind: 'stored',
      payload: buildBreadthPayload(stored.sessions, stored.memberCount, breadth),
    };
  }
  if (breadth.symbols.length === 0) return { kind: 'unavailable' };
  if (
    BREADTH_UNIVERSES[universe].minPriorRows > 0 ||
    breadth.symbols.length * breadthLookbackSessions(breadth) > BREADTH_UNBUILT_LIVE_MAX_ROWS
  ) {
    return { kind: 'preparing' };
  }
  return { kind: 'live' };
};

const handleBreadth = async (
  db: Db,
  url: URL,
  request: http.IncomingMessage,
  res: http.ServerResponse,
  signal: AbortSignal,
): Promise<void> => {
  const universe = url.searchParams.get('universe');
  if (universe !== null && !isBreadthUniverseId(universe)) {
    return sendCandleBatchJson(res, 400, { error: `Unknown breadth universe "${universe}".` });
  }
  const maxBodyBytes = universe === null ? BREADTH_MAX_BODY_BYTES : BREADTH_UNIVERSE_MAX_BODY_BYTES;
  let breadth: BreadthRequest;
  try {
    const raw = await readBody(request, maxBodyBytes);
    breadth = parseBreadthRequest(JSON.parse(raw) as unknown, universe);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return sendCandleBatchJson(res, 413, {
        error: `Breadth requests are limited to ${maxBodyBytes.toLocaleString('en-US')} bytes.`,
      });
    }
    if (error instanceof BreadthValidationError) {
      return sendCandleBatchJson(res, 400, { error: error.message });
    }
    return sendCandleBatchJson(res, 400, { error: 'Invalid JSON body.' });
  }

  try {
    signal.throwIfAborted();
    const key = JSON.stringify(breadth);
    if (universe !== null) {
      // A stored read is one indexed range scan, so it shares identical reads but skips the
      // in-flight limit that guards the live aggregation.
      let universeReads = universeBreadthReads.get(db);
      if (!universeReads) {
        universeReads = new Map();
        universeBreadthReads.set(db, universeReads);
      }
      let universeReading = universeReads.get(key);
      if (!universeReading) {
        universeReading = readUniverseBreadth(db, breadth, universe).finally(() => {
          universeReads?.delete(key);
        });
        universeReads.set(key, universeReading);
      }
      const outcome = await universeReading;
      signal.throwIfAborted();
      if (outcome.kind === 'stored') return sendCandleBatchJson(res, 200, outcome.payload);
      if (outcome.kind === 'unavailable') {
        return sendCandleBatchJson(res, 503, {
          error: 'Market breadth constituents are unavailable.',
        });
      }
      if (outcome.kind === 'preparing') {
        return sendJson(
          res,
          503,
          { error: 'Market breadth for this universe is being prepared.' },
          { 'cache-control': 'private, no-store', 'retry-after': '60' },
        );
      }
    }
    let reads = breadthReads.get(db);
    if (!reads) {
      reads = new Map();
      breadthReads.set(db, reads);
    }
    let reading = reads.get(key);
    if (!reading) {
      if (breadthReadsInFlight >= BREADTH_MAX_IN_FLIGHT) {
        return sendJson(
          res,
          429,
          { error: 'The breadth reader is busy. Retry shortly.' },
          { 'cache-control': 'private, no-store', 'retry-after': '2' },
        );
      }
      breadthReadsInFlight += 1;
      // `set local` bounds this read only. Without it a read the app has stopped waiting for
      // keeps its slot, its pool connection and the disk until it ends.
      reading = runBreadthTransaction(db, async (client) => {
        await client.query(`set local statement_timeout = ${BREADTH_LIVE_READ_TIMEOUT_MS}`);
        return readBreadthPayload(client, breadth);
      }).finally(() => {
        breadthReadsInFlight -= 1;
        reads?.delete(key);
      });
      reads.set(key, reading);
    }
    const payload = await reading;
    signal.throwIfAborted();
    return sendCandleBatchJson(res, 200, payload);
  } catch (error) {
    if (signal.aborted) return;
    console.error('[market-data] breadth read failed:', error);
    return sendCandleBatchJson(res, 502, { error: 'Failed to read market breadth.' });
  }
};

const handleBreadthStatus = async (db: Db, res: http.ServerResponse): Promise<void> => {
  try {
    return sendCandleBatchJson(res, 200, await readBreadthStatus(db));
  } catch (error) {
    console.error('[market-data] breadth status read failed:', error);
    return sendCandleBatchJson(res, 502, { error: 'Failed to read market breadth status.' });
  }
};

const handleProScriptScreen = async (
  screens: ProScriptScreenApi,
  request: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> => {
  let payload: ProScriptScreenInput;
  try {
    const raw = await readBody(request, PROSCRIPT_SCREEN_MAX_BODY_BYTES);
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new SyntaxError('Expected an object.');
    }
    payload = parsed as ProScriptScreenInput;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return sendJson(res, 413, {
        error: `ProScript screen requests are limited to ${PROSCRIPT_SCREEN_MAX_BODY_BYTES.toLocaleString('en-US')} bytes.`,
      });
    }
    return sendJson(res, 400, { error: 'Invalid JSON body.' });
  }

  if (proscriptScreensInFlight >= PROSCRIPT_SCREEN_MAX_IN_FLIGHT) {
    return sendJson(
      res,
      429,
      { error: 'The ProScript scanner is busy. Retry shortly.' },
      { 'retry-after': '5' },
    );
  }
  proscriptScreensInFlight += 1;
  try {
    return sendJson(res, 200, await screens.scan(payload), {
      'cache-control': 'private, no-store',
    });
  } catch (error) {
    if (error instanceof ProScriptScreenValidationError) {
      return sendJson(res, 400, { error: error.message });
    }
    console.error('[market-data] ProScript screen failed:', error);
    return sendJson(res, 500, { error: 'ProScript screen failed.' });
  } finally {
    proscriptScreensInFlight -= 1;
  }
};

const parseCandleRows = (value: unknown, venue: Venue): Candle[] => {
  if (!Array.isArray(value))
    throw new Error('candles must be an array of [time, open, high, low, close, volume] rows.');
  if (value.length > MAX_INGEST_ROWS)
    throw new Error(`candles is capped at ${MAX_INGEST_ROWS} rows per call.`);

  return value.map((row, index): Candle => {
    if (!Array.isArray(row) || row.length < 6) {
      throw new Error(`candles[${index}] must be a [time, open, high, low, close, volume] row.`);
    }
    const [time, open, high, low, close, volume] = row;
    const candle = { time, open, high, low, close, volume } as Candle;
    const reason = validateCandle(candle, {
      allowNonPositivePrices: venueAllowsNonPositivePrices(venue),
    });
    if (reason !== null) {
      throw new Error(`candles[${index}] is invalid: ${reason}.`);
    }
    return candle;
  });
};

const handleCandles = async (db: Db, url: URL, res: http.ServerResponse, signal: AbortSignal): Promise<void> => {
  const venue = url.searchParams.get('venue') ?? '';
  const symbol = (url.searchParams.get('symbol') ?? '').trim().toUpperCase();
  const interval = url.searchParams.get('interval') ?? '';

  if (!isVenue(venue)) return sendJson(res, 400, { error: `Invalid venue "${venue}".` });
  if (!YAHOO_SYMBOL_PATTERN.test(symbol)) return sendJson(res, 400, { error: 'Invalid symbol.' });
  if (!isInterval(interval))
    return sendJson(res, 400, { error: `Invalid interval "${interval}".` });
  if (!venueSupportsInterval(venue, interval))
    return sendJson(res, 400, { error: `Venue "${venue}" has no ${interval} series.` });

  let end = Date.now();
  let start: number | undefined;
  const refreshTail = url.searchParams.get('refreshTail') === 'true';
  const allowPartial = refreshTail && url.searchParams.get('partial') === 'true';
  try {
    end = parseTimeParam(url.searchParams.get('endTime'), 'endTime') ?? Date.now();
    start = parseTimeParam(url.searchParams.get('startTime'), 'startTime');
    if (start !== undefined && start >= end) throw new Error('startTime must be before endTime.');
  } catch (error) {
    return sendJson(res, 400, {
      error: error instanceof Error ? error.message : 'Invalid time range.',
    });
  }

  const requestedLimit = Number(url.searchParams.get('limit') ?? '1000');
  const limit = Number.isFinite(requestedLimit)
    ? Math.max(1, Math.min(config.maxLimit, Math.floor(requestedLimit)))
    : 1000;

  try {
    const result = await getLakeCandles(db, {
      venue,
      symbol,
      interval,
      limit,
      end,
      start,
      refreshTail,
      allowPartial,
      signal,
    });
    return sendJson(res, 200, result.candles.map(toTuple), {
      'x-market-data-source': result.source,
      // The app is a separately deployed image and coerces any `x-market-data-refresh`
      // token it does not recognise to `degraded` -- which would brand a delisted
      // symbol's complete series stale for as long as the two images disagree. States
      // added after that three-token contract therefore collapse onto the nearest
      // legacy token here and travel verbatim on `x-market-data-tail-state`, so both
      // deploy orderings are safe. When a reader adopts the new header, an unrecognised
      // value of it must fall back to this one rather than coercing to `degraded`.
      'x-market-data-refresh':
        result.refresh === 'fresh-unverified' || result.refresh === 'deferred'
          ? 'fresh'
          : result.refresh,
      'x-market-data-tail-state': result.refresh,
      'x-market-data-bars': String(result.candles.length),
    });
  } catch (error) {
    if (signal.aborted) return;
    return sendJson(res, 502, {
      error: error instanceof Error ? error.message : 'Failed to fetch candles.',
    });
  }
};

const handleIngest = async (db: Db, request: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
  let payload: unknown;
  try {
    payload = JSON.parse(await readBody(request));
  } catch (error) {
    return sendJson(res, 400, {
      error: error instanceof Error ? error.message : 'Invalid JSON body.',
    });
  }

  const body = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const venue = typeof body.venue === 'string' ? body.venue : '';
  const symbol = typeof body.symbol === 'string' ? body.symbol.trim().toUpperCase() : '';
  const interval = typeof body.interval === 'string' ? body.interval : '';

  if (!isVenue(venue)) return sendJson(res, 400, { error: `Invalid venue "${venue}".` });
  if (!YAHOO_SYMBOL_PATTERN.test(symbol)) return sendJson(res, 400, { error: 'Invalid symbol.' });
  if (!isInterval(interval))
    return sendJson(res, 400, { error: `Invalid interval "${interval}".` });
  if (!venueSupportsInterval(venue, interval))
    return sendJson(res, 400, { error: `Venue "${venue}" has no ${interval} series.` });

  let candles: Candle[];
  try {
    candles = dedupeAndSort(parseCandleRows(body.candles, venue));
  } catch (error) {
    return sendJson(res, 400, {
      error: error instanceof Error ? error.message : 'Invalid candles.',
    });
  }

  const upserted = await upsertCandles(
    db,
    venue,
    symbol,
    interval,
    candles.map((candle) => ({ ...candle, sourceProvider: 'external' })),
  );
  if (candles.length > 0) {
    // External producers prove that the series is available, but not that their
    // payload connects to the lake's provider-certified contiguous anchor.
    await clearSeriesUnavailable(db, venue, symbol, interval);
  }
  return sendJson(res, 200, { upserted });
};

/*
 * Backtest HTTP contract (proxied by the app under /api/backtester):
 * - GET /backtests/universe -> versioned, hashed, filtered symbol page.
 * - POST /backtests -> BacktestRunResource (202).
 * - GET /backtests/:id -> BacktestRunResource.
 * - GET /backtests/:id/results -> ordered compact BacktestResultsPage, sortable
 *   by symbol metric.
 * - GET /backtests/:id/trades -> ordered, paginated BacktestTradesPage.
 * - GET /backtests/:id/export/:format -> streamed CSV or PDF report.
 * - POST /backtests/:id/cancel -> BacktestRunResource (202).
 * The worker is intentionally decoupled from request lifetime; cancelling an
 * HTTP request never cancels a persisted run.
 */
const handleBacktestUniverse = (backtests: BacktestApi, url: URL, res: http.ServerResponse): void => {
  try {
    const query = (url.searchParams.get('q') ?? '').trim();
    if (query.length > BACKTEST_QUERY_MAX_LENGTH) {
      throw new BacktestValidationError(`q is capped at ${BACKTEST_QUERY_MAX_LENGTH} characters.`);
    }
    const offset = parsePageInteger(
      url.searchParams.get('offset'),
      'offset',
      0,
      0,
      Number.MAX_SAFE_INTEGER,
    );
    const limit = parsePageInteger(
      url.searchParams.get('limit'),
      'limit',
      100,
      1,
      BACKTEST_MAX_PAGE_SIZE,
    );
    const page = backtests.universe(query, offset, limit);
    return sendJson(res, 200, page, {
      'cache-control': 'public, max-age=300',
      etag: `"${page.hash}"`,
    });
  } catch (error) {
    return sendBacktestError(res, error);
  }
};

const handleCreateBacktest = async (
  backtests: BacktestApi,
  request: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> => {
  try {
    const payload = JSON.parse(await readBody(request, BACKTEST_CREATE_MAX_BODY_BYTES)) as unknown;
    return sendJson(res, 202, await backtests.create(payload), {
      'cache-control': 'private, no-store',
    });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return sendJson(res, 413, {
        error: `Backtest requests are limited to ${BACKTEST_CREATE_MAX_BODY_BYTES.toLocaleString('en-US')} bytes.`,
      });
    }
    if (error instanceof SyntaxError) {
      return sendJson(res, 400, { error: 'Invalid JSON body.' });
    }
    return sendBacktestError(res, error);
  }
};

const handleGetBacktest = async (backtests: BacktestApi, id: string, res: http.ServerResponse): Promise<void> => {
  try {
    return sendJson(res, 200, await backtests.get(id), {
      'cache-control': 'private, no-store',
    });
  } catch (error) {
    return sendBacktestError(res, error);
  }
};

const handleBacktestResults = async (
  backtests: BacktestApi,
  id: string,
  url: URL,
  res: http.ServerResponse,
): Promise<void> => {
  try {
    const offset = parsePageInteger(
      url.searchParams.get('offset'),
      'offset',
      0,
      0,
      Number.MAX_SAFE_INTEGER,
    );
    const limit = parsePageInteger(
      url.searchParams.get('limit'),
      'limit',
      100,
      1,
      BACKTEST_MAX_PAGE_SIZE,
    );
    const query = (url.searchParams.get('query') ?? '').trim();
    if (query.length > BACKTEST_QUERY_MAX_LENGTH) {
      throw new BacktestValidationError(
        `query is capped at ${BACKTEST_QUERY_MAX_LENGTH} characters.`,
      );
    }
    const rawStatus = url.searchParams.get('status');
    if (rawStatus !== null && !['success', 'error', 'queued'].includes(rawStatus)) {
      throw new BacktestValidationError('status must be success, error, or queued.');
    }
    const status = rawStatus as BacktestResultStatus | null;
    // Rejected here rather than silently ignored, for the same reason the trade
    // ledger rejects it: a sort the service quietly dropped would page the
    // client through the run in an order it is not showing.
    const rawSort = url.searchParams.get('sort');
    if (rawSort !== null && !isBacktestResultSort(rawSort)) {
      throw new BacktestValidationError('sort is not a sortable result column.');
    }
    const sort = rawSort;
    const rawDirection = url.searchParams.get('direction');
    if (rawDirection !== null && rawDirection !== 'asc' && rawDirection !== 'desc') {
      throw new BacktestValidationError('direction must be asc or desc.');
    }
    const direction = (rawDirection ?? 'asc') as BacktestSortDirection;
    return sendJson(
      res,
      200,
      await backtests.results(id, offset, limit, query, status, sort, direction),
      { 'cache-control': 'private, no-store' },
    );
  } catch (error) {
    return sendBacktestError(res, error);
  }
};

const handleBacktestTrades = async (
  backtests: BacktestApi,
  id: string,
  url: URL,
  res: http.ServerResponse,
): Promise<void> => {
  try {
    const offset = parsePageInteger(
      url.searchParams.get('offset'),
      'offset',
      0,
      0,
      Number.MAX_SAFE_INTEGER,
    );
    const limit = parsePageInteger(
      url.searchParams.get('limit'),
      'limit',
      100,
      1,
      BACKTEST_MAX_PAGE_SIZE,
    );
    const query = (url.searchParams.get('query') ?? '').trim();
    if (query.length > BACKTEST_QUERY_MAX_LENGTH) {
      throw new BacktestValidationError(
        `query is capped at ${BACKTEST_QUERY_MAX_LENGTH} characters.`,
      );
    }
    // Rejected here rather than silently ignored: a sort the service quietly
    // dropped would page the client through the ledger in an order it is not
    // showing.
    const rawSort = url.searchParams.get('sort');
    if (rawSort !== null && !isBacktestTradeSort(rawSort)) {
      throw new BacktestValidationError('sort is not a sortable trade column.');
    }
    const sort = rawSort;
    const rawDirection = url.searchParams.get('direction');
    if (rawDirection !== null && rawDirection !== 'asc' && rawDirection !== 'desc') {
      throw new BacktestValidationError('direction must be asc or desc.');
    }
    const direction = (rawDirection ?? 'asc') as BacktestSortDirection;
    return sendJson(res, 200, await backtests.trades(id, offset, limit, query, sort, direction), {
      'cache-control': 'private, no-store',
    });
  } catch (error) {
    return sendBacktestError(res, error);
  }
};

const handleBacktestExport = async (
  backtests: BacktestApi,
  id: string,
  format: BacktestExportFormat,
  request: http.IncomingMessage,
  res: http.ServerResponse,
  preflight = false,
): Promise<void> => {
  const signal = createDisconnectSignal(request, res);
  try {
    if (preflight) {
      await backtests.validateExport(id, signal);
      return sendJson(res, 200, { available: true }, { 'cache-control': 'private, no-store' });
    }
    const report = await backtests.exportReport(id, format, signal);
    res.writeHead(200, {
      'cache-control': 'private, no-store',
      'content-disposition': `attachment; filename="${report.filename}"`,
      'content-type': report.contentType,
      'x-content-type-options': 'nosniff',
    });
    await pipeline(report.stream, res, { signal });
  } catch (error) {
    if (signal.aborted) return;
    if (!res.headersSent) return sendBacktestError(res, error);
    console.error('[market-data] backtest export stream failed:', error);
    res.destroy(error instanceof Error ? error : undefined);
  }
};

const handleCancelBacktest = async (
  backtests: BacktestApi,
  id: string,
  res: http.ServerResponse,
): Promise<void> => {
  try {
    return sendJson(res, 202, await backtests.cancel(id), {
      'cache-control': 'private, no-store',
    });
  } catch (error) {
    return sendBacktestError(res, error);
  }
};

/**
 * Lower a Python chart study to ProScript. The app publishes the ProScript, so
 * the response carries the lowered source plus the two fields the caller would
 * otherwise have to re-derive by compiling it again.
 */
const handleIndicatorCompile = async (
  indicators: PythonIndicatorCompiler | undefined,
  request: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> => {
  if (!indicators) {
    return sendJson(res, 503, { error: 'Python indicator compilation is not configured.' });
  }

  let source: string;
  try {
    const raw = await readBody(request, INDICATOR_COMPILE_MAX_BODY_BYTES);
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new SyntaxError('Expected an object.');
    }
    const candidate = (parsed as { source?: unknown }).source;
    if (typeof candidate !== 'string') throw new SyntaxError('Expected a string source.');
    source = candidate;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return sendJson(res, 413, {
        error: `Indicator sources are limited to ${INDICATOR_COMPILE_MAX_BODY_BYTES.toLocaleString('en-US')} bytes.`,
      });
    }
    return sendJson(res, 400, { error: 'Invalid JSON body.' });
  }

  if (indicatorCompilesInFlight >= INDICATOR_COMPILE_MAX_IN_FLIGHT) {
    return sendJson(
      res,
      429,
      { error: 'The Python compiler is busy. Retry shortly.' },
      { 'retry-after': '2' },
    );
  }
  indicatorCompilesInFlight += 1;
  try {
    const program = await indicators.compileIndicator(source);
    return sendJson(
      res,
      200,
      { proscriptSource: program.source, title: program.title, pane: program.pane },
      { 'cache-control': 'private, no-store' },
    );
  } catch (error) {
    if (error instanceof PythonStrategyValidationError) {
      return sendJson(res, 400, { error: error.message });
    }
    if (error instanceof PythonRunnerUnavailableError) {
      return sendJson(res, 503, { error: error.message });
    }
    console.error('[market-data] indicator compile failed:', error);
    return sendJson(res, 500, { error: 'Indicator compilation failed.' });
  } finally {
    indicatorCompilesInFlight -= 1;
  }
};

export interface ServerOptions {
  backtests?: BacktestApi;
  indicators?: PythonIndicatorCompiler;
  proscriptScreens?: ProScriptScreenApi;
  backtestWorkerHealth?: () => BacktestWorkerHealth;
}

export const createServer = (db: Db, options: ServerOptions = {}): http.Server => {
  const universe = loadBacktestUniverse();
  const backtests = options.backtests ?? createBacktestApi(db, universe);
  const proscriptScreens = options.proscriptScreens ?? createProScriptScreenApi(db, universe);
  return http.createServer(async (request, res) => {
    const startedAt = Date.now();
    // Registered before routing: a handler that answers without awaiting anything, which is
    // every GET /candles validation 400, finishes before a `finally` block runs, so a listener
    // added there never saw it and those rejections were missing from the log.
    res.once('finish', () => {
      console.log(
        `[market-data] ${request.method} ${request.url} → ${res.statusCode} (${Date.now() - startedAt}ms)`,
      );
    });
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');

      if (url.pathname === '/operations/backtests') {
        if (!acceptsOperationsToken(request.headers.authorization, process.env.OBSERVABILITY_TOKEN))
          return sendJson(res, 401, { error: 'Unauthorized' }, { 'cache-control': 'no-store' });
        if (request.method !== 'GET')
          return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET' });
        return sendJson(res, 200, await readBacktestHealth(db, options.backtestWorkerHealth?.()), {
          'cache-control': 'no-store',
        });
      }

      if (url.pathname === '/live' && request.method === 'GET') {
        return sendJson(res, 200, { ok: true });
      }
      if (url.pathname === '/health' && request.method === 'GET') {
        const [dbReady, pythonReady] = await Promise.all([
          healthCheck(db),
          backtests.pythonReady?.().catch(() => false) ?? Promise.resolve(null),
        ]);
        const ok = dbReady && pythonReady !== false;
        return sendJson(res, ok ? 200 : 503, {
          ok,
          db: dbReady ? 'up' : 'down',
          python: pythonReady === null ? 'disabled' : pythonReady ? 'up' : 'down',
        });
      }
      if (url.pathname === '/candles' && request.method === 'GET') {
        return await handleCandles(db, url, res, createDisconnectSignal(request, res));
      }
      if (
        (url.pathname === '/candles/batch' || url.pathname === '/candles/batch/v2') &&
        request.method === 'POST'
      ) {
        return await handleCandleBatch(
          db,
          request,
          res,
          createDisconnectSignal(request, res),
          url.pathname.endsWith('/v2'),
        );
      }
      if (url.pathname === '/breadth' && request.method === 'POST') {
        return await handleBreadth(db, url, request, res, createDisconnectSignal(request, res));
      }
      if (url.pathname === '/breadth/status' && request.method === 'GET') {
        return await handleBreadthStatus(db, res);
      }
      if (url.pathname === '/ingest' && request.method === 'POST') {
        return await handleIngest(db, request, res);
      }
      if (url.pathname === '/screens/proscript' && request.method === 'POST') {
        return await handleProScriptScreen(proscriptScreens, request, res);
      }
      if (url.pathname === '/indicators/compile' && request.method === 'POST') {
        return await handleIndicatorCompile(options.indicators, request, res);
      }
      if (url.pathname === '/backtests/universe' && request.method === 'GET') {
        return handleBacktestUniverse(backtests, url, res);
      }
      if (url.pathname === '/backtests' && request.method === 'POST') {
        return await handleCreateBacktest(backtests, request, res);
      }
      const resultsMatch = /^\/backtests\/([^/]+)\/results$/.exec(url.pathname);
      if (resultsMatch && request.method === 'GET') {
        return await handleBacktestResults(backtests, resultsMatch[1], url, res);
      }
      const tradesMatch = /^\/backtests\/([^/]+)\/trades$/.exec(url.pathname);
      if (tradesMatch && request.method === 'GET') {
        return await handleBacktestTrades(backtests, tradesMatch[1], url, res);
      }
      const exportMatch = /^\/backtests\/([^/]+)\/export\/(csv|pdf)$/.exec(url.pathname);
      if (exportMatch && request.method === 'GET') {
        return await handleBacktestExport(
          backtests,
          exportMatch[1],
          exportMatch[2] as BacktestExportFormat,
          request,
          res,
          url.searchParams.get('preflight') === '1',
        );
      }
      const cancelMatch = /^\/backtests\/([^/]+)\/cancel$/.exec(url.pathname);
      if (cancelMatch && request.method === 'POST') {
        return await handleCancelBacktest(backtests, cancelMatch[1], res);
      }
      const runMatch = /^\/backtests\/([^/]+)$/.exec(url.pathname);
      if (runMatch && request.method === 'GET') {
        return await handleGetBacktest(backtests, runMatch[1], res);
      }

      return sendJson(res, 404, { error: 'Not found.' });
    } catch (error) {
      console.error('[market-data] unhandled request error:', error);
      return sendJson(res, 500, { error: 'Internal error.' });
    }
  });
};
