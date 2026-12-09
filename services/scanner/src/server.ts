import http from 'node:http';

import {
  SCANNER_ALGO_VERSION,
  isScannerFilterState,
  scannerFilterStateError,
  type ScannerQuery,
} from '../../../packages/scanner-core/src/index.ts';

import { config } from './config.ts';
import {
  healthCheck,
  logHeldClientErrors,
  searchSymbolDirectory,
  selectDailySessions,
  selectSnapshotCoverage,
  selectSymbolClassification,
  selectSymbolDirectoryFreshness,
  type Db,
  type DbQueryExecutor,
} from './db.ts';
import { answerFinancialsRequest } from './financials-endpoint.ts';
import { isVenue, type Venue } from './intervals.ts';
import { RefineLimitError } from './refine.ts';
import { selectProScriptSweepCoverage } from './proscript-signals.ts';
import { selectTrendlineSweepCoverage } from './trendline-settings.ts';
import { selectVolumeZoneSweepCoverage } from './volume-zone-settings.ts';
import {
  runScan,
  SCANNER_INACTIVE_AFTER_MS,
  SCANNER_STALLED_SESSION_MIN_ROWS,
  ScanUnavailableError,
  ScanValidationError,
  type ScanOptions,
} from './scan.ts';
import { ScannerPendingError } from './multi-timeframe-levels.ts';
import { buildSupportDistanceDiagnostics } from './support-distance-diagnostics.ts';

export interface ServerOptions {
  maintainedIntervals: readonly string[];
  fundamentalsStaleMs: number;
  maxLimit: number;
  maxRows: number;
  maxInFlight: number;
  maxBodyBytes: number;
  refineConcurrency: number;
  refineMaxCandidates: number;
  trendlineMaxSets: number;
  trendlineSettingsTtlMs: number;
  trendlineSweepRetryMs: number;
  proscriptMaxSets: number;
  proscriptSettingsTtlMs: number;
  proscriptSweepRetryMs: number;
  trendlineSnapshotMaxBars: number;
  volumeZoneMaxSets: number;
  volumeZoneSettingsTtlMs: number;
  volumeZoneSweepRetryMs: number;
  refinePendingAfterMs?: number;
  symbolDirectoryMaxLimit: number;
  symbolClassificationMaxSymbols: number;
  /** `/health` reads here, never on the request pool, so a long request read cannot starve it. */
  healthDb: Db;
  /** Defaults to `COVERAGE_STATEMENT_TIMEOUT_MS`; tests shorten it. */
  coverageStatementTimeoutMs?: number;
  /** Worker pods stay unready until their PostgreSQL advisory leadership is active. */
  isReady?: () => boolean;
  /** Defaults to `SCANNER_FINANCIALS_PRICES_ENABLED`; tests set it. */
  financialsPricesEnabled?: boolean;
}

/** A query longer than this is not a ticker or a company name, it is a paste accident. */
const SYMBOL_QUERY_MAX_LENGTH = 64;
const SYMBOL_DEFAULT_LIMIT = 30;
/** The same shape the directory writer accepts, so a request can never ask about an unstorable key. */
const SYMBOL_TOKEN = /^[A-Z0-9][A-Z0-9.^-]{0,29}$/;

/**
 * The longest one `/coverage` statement may hold an API connection. It is the observability
 * probe's whole 8 s budget, and under the pool's 10 s acquisition timeout, so a scan queued behind
 * a coverage read still gets the connection.
 */
const COVERAGE_STATEMENT_TIMEOUT_MS = 8_000;

/**
 * Runs one read in its own read-only transaction. `set local` bounds this read only and ends with
 * the transaction, so the pooled connection goes back without a timeout. A pool-wide
 * `statement_timeout` would also cancel the shared cold base-row read, which must finish for the
 * cache to warm.
 */
const readWithStatementTimeout = async <T>(
  db: Db,
  timeoutMs: number,
  signal: AbortSignal,
  read: (client: DbQueryExecutor) => Promise<T>,
): Promise<T> => {
  signal.throwIfAborted();
  const client = await db.connect();
  const stopLoggingClientErrors = logHeldClientErrors(client);
  let broken = false;
  try {
    // The caller can leave while this request waits for the connection.
    signal.throwIfAborted();
    await client.query('begin read only');
    await client.query(`set local statement_timeout = ${timeoutMs}`);
    const result = await read(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {
      broken = true;
    });
    throw error;
  } finally {
    stopLoggingClientErrors();
    client.release(broken);
  }
};

/** Sends JSON that is already text, such as a response with stored documents spliced in. */
const jsonText = (
  res: http.ServerResponse,
  status: number,
  payload: string,
  headers: Record<string, string> = {},
): void => {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    // Scan results are account-shaped and never belong in a shared cache.
    'cache-control': 'private, no-store',
    ...headers,
  });
  res.end(payload);
};

const json = (
  res: http.ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void => jsonText(res, status, JSON.stringify(body), headers);

export class ScanBodyTooLargeError extends Error {}

/**
 * Buffers the request body up to a hard limit.
 *
 * An oversized body stops being buffered but is still drained rather than destroyed: tearing the
 * socket down mid-upload leaves the caller with a connection reset, which is indistinguishable from
 * the service being down. Draining costs a little bandwidth and buys an honest status code.
 */
const readBody = (request: http.IncomingMessage, maxBytes: number): Promise<string> =>
  new Promise((resolve, reject) => {
    let size = 0;
    let overflowed = false;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      if (overflowed) return;
      size += chunk.length;
      if (size > maxBytes) {
        overflowed = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (overflowed) {
        reject(new ScanBodyTooLargeError(`Request body exceeds ${maxBytes} bytes.`));
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    request.on('error', reject);
  });

export const createServer = (db: Db, options: ServerOptions): http.Server<typeof http.IncomingMessage, typeof http.ServerResponse> => {
  let inFlight = 0;

  const handleScan = async (request: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    // A full-universe scan is bounded work but not free work, so the boundary admits a fixed number
    // of callers and tells the rest to come back rather than queueing without limit.
    if (inFlight >= options.maxInFlight) {
      return json(
        res,
        429,
        { error: 'The scanner is busy. Try again shortly.' },
        { 'retry-after': '2' },
      );
    }
    inFlight += 1;
    // A caller that gives up -- the app's 20s abort, a closed tab, the deploy gate's timeout --
    // closes the connection, and nothing it could still be sent is worth a slot. Before this the
    // slot was held until the scan finished for nobody: on 2026-10-02 each abandoned gate scan
    // sat in the cold base-row read holding one, and after sixteen the engine answered every
    // scan 429. `res` and not `request`: a request's 'close' fires once its body has been read.
    // The slot is still released only in `finally`, so it is never released twice.
    const clientDisconnect = new AbortController();
    const startedAt = Date.now();
    let scanQuery: ScannerQuery | undefined;
    const abortOnDisconnect = (): void => {
      if (!res.writableFinished) clientDisconnect.abort();
    };
    res.on('close', abortOnDisconnect);
    try {
      const raw = await readBody(request, options.maxBodyBytes);
      let payload: unknown;
      try {
        payload = JSON.parse(raw) as unknown;
      } catch {
        throw new ScanValidationError('Request body must be JSON.');
      }
      if (typeof payload !== 'object' || payload === null) {
        throw new ScanValidationError('Request body must be an object.');
      }
      const body = payload as Record<string, unknown>;
      const venue = typeof body.venue === 'string' ? body.venue : 'stocks';
      if (!isVenue(venue)) throw new ScanValidationError(`Unsupported venue: ${venue}.`);
      // Validation is the app's own type guard, so the service accepts exactly the queries the app
      // can express -- no second, drifting definition of a valid filter. `runScan` bounds offset
      // and limit itself, since `ScannerFilterState` does not carry them.
      if (!isScannerFilterState(body.query)) {
        throw new ScanValidationError('query is not a valid scanner query.');
      }
      // A filter the scan cannot read would otherwise pass every row, or none.
      const queryError = scannerFilterStateError(body.query);
      if (queryError) throw new ScanValidationError(queryError);
      const query: ScannerQuery = {
        ...body.query,
        offset: Number(body.offset ?? 0),
        limit: Number(body.limit ?? 100),
      };
      scanQuery = query;

      const scanOptions: ScanOptions = {
        venue: venue,
        maintainedIntervals: options.maintainedIntervals,
        fundamentalsStaleMs: options.fundamentalsStaleMs,
        maxLimit: options.maxLimit,
        maxRows: options.maxRows,
        strict: body.strict === true,
        refineConcurrency: options.refineConcurrency,
        refineMaxCandidates: options.refineMaxCandidates,
        refinePendingAfterMs: options.refinePendingAfterMs ?? 8_000,
        trendlineMaxSets: options.trendlineMaxSets,
        trendlineSettingsTtlMs: options.trendlineSettingsTtlMs,
        trendlineSweepRetryMs: options.trendlineSweepRetryMs,
        proscriptMaxSets: options.proscriptMaxSets,
        proscriptSettingsTtlMs: options.proscriptSettingsTtlMs,
        proscriptSweepRetryMs: options.proscriptSweepRetryMs,
        trendlineSnapshotMaxBars: options.trendlineSnapshotMaxBars,
        volumeZoneMaxSets: options.volumeZoneMaxSets,
        volumeZoneSettingsTtlMs: options.volumeZoneSettingsTtlMs,
        volumeZoneSweepRetryMs: options.volumeZoneSweepRetryMs,
        signal: clientDisconnect.signal,
      };
      const result = await runScan(db, query, scanOptions);
      return json(res, 200, { algoVersion: SCANNER_ALGO_VERSION, ...result });
    } catch (error) {
      const abandoned = clientDisconnect.signal.aborted && error === clientDisconnect.signal.reason;
      if (scanQuery && !(error instanceof ScannerPendingError)) {
        for (const diagnostic of buildSupportDistanceDiagnostics([], scanQuery, 0)) {
          const event = JSON.stringify({
            event: abandoned ? 'scanner-support-distance-abandoned' : 'scanner-support-distance-failed',
            family: diagnostic.family,
            field: diagnostic.field,
            timeframe: diagnostic.timeframe,
            geometrySignature: diagnostic.geometrySignature,
            durationMs: Date.now() - startedAt,
            errorType: error instanceof Error ? error.name : 'UnknownError',
          });
          if (abandoned) console.info(event);
          else console.warn(event);
        }
      }
      // Nobody is left to answer, and a 500 with a stack would read as an engine fault.
      if (abandoned) {
        console.warn(
          `[scanner] scan abandoned by its client after ${Date.now() - startedAt}ms; slot released`,
        );
        return;
      }
      throw error;
    } finally {
      res.off('close', abortOnDisconnect);
      inFlight -= 1;
    }
  };

  const handleCoverage = async (venue: Venue, res: http.ServerResponse): Promise<void> => {
    // The observability probe gives up after 8 s and asks again 75 s later. Its reads used to run
    // on for nobody: after the 2026-10-06 reboot they helped hold both API connections for 32
    // minutes. A read already running ends at its statement timeout; no later read starts.
    const clientDisconnect = new AbortController();
    const startedAt = Date.now();
    const abortOnDisconnect = (): void => {
      if (!res.writableFinished) clientDisconnect.abort();
    };
    res.on('close', abortOnDisconnect);
    const timeoutMs = options.coverageStatementTimeoutMs ?? COVERAGE_STATEMENT_TIMEOUT_MS;
    const read = <T>(run: (client: DbQueryExecutor) => Promise<T>): Promise<T> =>
      readWithStatementTimeout(db, timeoutMs, clientDisconnect.signal, run);
    try {
      // Sequential, not `Promise.all`. These four each take their own pool connection, and the
      // API pool is deliberately small -- `createScannerDatabasePools` leaves the background
      // workers and the lifetime advisory-lock client their share. Running them together means
      // one request needs four connections at once, so the last two wait out
      // `connectionTimeoutMillis` and throw "timeout exceeded when trying to connect" while the
      // first two are still reading. An endpoint must never need more concurrent connections
      // than its own pool can hand it: that starves only itself, and it did -- it is what fails
      // the deploy's readiness probe and then fails the rollback identically, because both
      // images share the pool split.
      // The daily sessions share the snapshot read's lease and transaction, so a probe still takes
      // four leases; a client that left during the first statement stops the second.
      const { coverage, dailySessions } = await read(async (client) => {
        const perInterval = await selectSnapshotCoverage(
          client,
          venue,
          SCANNER_ALGO_VERSION,
          SCANNER_INACTIVE_AFTER_MS,
        );
        clientDisconnect.signal.throwIfAborted();
        const sessions = await selectDailySessions(client, venue, SCANNER_STALLED_SESSION_MIN_ROWS);
        return { coverage: perInterval, dailySessions: sessions };
      });
      // Each interval's row count and newest write, read before the registries: the identity the
      // ready-marker tallies are checked against, so an unchanged interval costs no statement.
      const snapshot = new Map(
        coverage.map((row) => [
          row.interval,
          { symbols: row.symbols, newestUpdate: row.newestUpdate },
        ]),
      );
      const trendlines = await read((client) =>
        selectTrendlineSweepCoverage(client, venue, snapshot),
      );
      const volumeZones = await read((client) =>
        selectVolumeZoneSweepCoverage(client, venue, snapshot),
      );
      const indicatorSignals = await read((client) =>
        selectProScriptSweepCoverage(client, venue, snapshot),
      );
      return json(res, 200, {
        venue,
        algoVersion: SCANNER_ALGO_VERSION,
        coverage,
        dailySessions,
        trendlines,
        volumeZones,
        indicatorSignals,
      });
    } catch (error) {
      if (clientDisconnect.signal.aborted) {
        console.warn(
          `[scanner] coverage abandoned by its client after ${Date.now() - startedAt}ms`,
        );
        return;
      }
      throw error;
    } finally {
      res.off('close', abortOnDisconnect);
    }
  };

  const handleFinancials = async (
    symbol: string | null,
    res: http.ServerResponse,
  ): Promise<void> => {
    // Like /coverage: a caller that leaves stops the reads it no longer waits for.
    const clientDisconnect = new AbortController();
    const abortOnDisconnect = (): void => {
      if (!res.writableFinished) clientDisconnect.abort();
    };
    res.on('close', abortOnDisconnect);
    try {
      const answer = await answerFinancialsRequest(db, symbol, clientDisconnect.signal, {
        pricesEnabled: options.financialsPricesEnabled ?? config.financialsPricesEnabled,
      });
      return jsonText(res, answer.status, answer.body, answer.headers);
    } catch (error) {
      if (clientDisconnect.signal.aborted) return;
      throw error;
    } finally {
      res.off('close', abortOnDisconnect);
    }
  };

  return http.createServer((request, res) => {
    void (async (): Promise<void> => {
      try {
        const url = new URL(request.url ?? '/', 'http://localhost');

        if (url.pathname === '/live' && request.method === 'GET') {
          return json(res, 200, { status: 'ok' });
        }
        if (url.pathname === '/health' && request.method === 'GET') {
          const databaseReady = await healthCheck(options.healthDb);
          const leadershipReady = options.isReady?.() ?? true;
          const ready = databaseReady && leadershipReady;
          return json(res, ready ? 200 : 503, {
            status: ready ? 'ok' : 'degraded',
            database: databaseReady ? 'up' : 'down',
            leadership:
              options.isReady === undefined
                ? 'not-required'
                : leadershipReady
                  ? 'acquired'
                  : 'waiting',
            algoVersion: SCANNER_ALGO_VERSION,
            maintainedIntervals: options.maintainedIntervals,
          });
        }

        if (url.pathname === '/coverage' && request.method === 'GET') {
          const venue = url.searchParams.get('venue') ?? 'stocks';
          if (!isVenue(venue)) {
            return json(res, 400, { error: `Unsupported venue: ${venue}.` });
          }
          // Two different questions, and the second one is the reason this endpoint is worth
          // reading. `coverage` answers "how much of the market does the snapshot describe"; every
          // row can be present and current and a filter still match nobody, because the *key* it
          // reads was never written. `trendlines`, `volumeZones` and `indicatorSignals` are that
          // second question for the three conditions whose keys depend on a registry: `missing`
          // above zero on a set swept longer ago than one sweep takes is a defect, not a transient.
          // See selectTrendlineSweepCoverage, selectVolumeZoneSweepCoverage and
          // selectProScriptSweepCoverage. Published ProScript studies carry one more of their own:
          // `readable: false` means the study was edited after registration, so the keys the
          // registry names are not the keys any filter is now asking for.
          return await handleCoverage(venue, res);
        }

        // Symbol search. One indexed query answering a keystroke, so it stays outside `/scan`'s
        // in-flight admission control -- queueing it behind full-universe scans is exactly the
        // latency this endpoint exists to remove.
        if (url.pathname === '/symbols' && request.method === 'GET') {
          const query = (url.searchParams.get('q') ?? '').trim();
          if (query.length === 0) {
            return json(res, 200, { results: [], total: 0, asOf: null });
          }
          if (query.length > SYMBOL_QUERY_MAX_LENGTH) {
            return json(res, 400, {
              error: `q must be at most ${SYMBOL_QUERY_MAX_LENGTH} characters.`,
            });
          }

          const rawLimit = url.searchParams.get('limit');
          const parsedLimit = rawLimit === null ? SYMBOL_DEFAULT_LIMIT : Number(rawLimit);
          if (!Number.isFinite(parsedLimit) || parsedLimit < 1) {
            return json(res, 400, { error: 'limit must be a positive number.' });
          }
          const limit = Math.min(Math.floor(parsedLimit), options.symbolDirectoryMaxLimit);

          const [results, freshness] = await Promise.all([
            searchSymbolDirectory(db, query, limit),
            selectSymbolDirectoryFreshness(db),
          ]);
          return json(res, 200, {
            results,
            total: results.length,
            asOf: freshness.fetchedAt,
            symbols: freshness.symbols,
          });
        }

        // Classification lookup for the chart's details pane. A batch of exact symbols rather than
        // a search, and an indexed primary-key probe rather than a scan, so it shares `/symbols`'
        // reasoning for staying outside `/scan`'s in-flight admission control.
        if (url.pathname === '/symbols/classification' && request.method === 'GET') {
          const raw = (url.searchParams.get('symbols') ?? '').trim();
          if (raw.length === 0) {
            return json(res, 200, { results: [], total: 0 });
          }
          const requested = Array.from(
            new Set(
              raw
                .split(',')
                .map((entry) => entry.trim().toUpperCase())
                .filter(Boolean),
            ),
          );
          if (requested.length > options.symbolClassificationMaxSymbols) {
            return json(res, 400, {
              error: `symbols must contain at most ${options.symbolClassificationMaxSymbols} entries.`,
            });
          }
          if (requested.some((symbol) => !SYMBOL_TOKEN.test(symbol))) {
            return json(res, 400, { error: 'symbols contains an invalid ticker.' });
          }

          const results = await selectSymbolClassification(db, requested);
          return json(res, 200, { results, total: results.length });
        }

        // Stored financials for one symbol. A handful of primary-key reads on one connection, so
        // it shares `/symbols`' reasoning for staying outside `/scan`'s admission control.
        if (url.pathname === '/financials' && request.method === 'GET') {
          return await handleFinancials(url.searchParams.get('symbol'), res);
        }

        if (url.pathname === '/scan' && request.method === 'POST') {
          return await handleScan(request, res);
        }

        return json(res, 404, { error: 'Not found.' });
      } catch (error) {
        if (error instanceof ScannerPendingError) {
          return json(
            res,
            202,
            {
              status: 'pending',
              error: error.message,
              retryAfterMs: 2_000,
            },
            { 'retry-after': '2' },
          );
        }
        if (error instanceof ScanBodyTooLargeError) {
          return json(res, 413, { error: error.message });
        }
        if (error instanceof ScanValidationError) {
          return json(res, 400, { error: error.message });
        }
        // The scan is well formed but asks for more history work than one request may do. 413 says
        // "narrow it", which is the actionable answer; a 500 would say "try again" and never work.
        if (error instanceof RefineLimitError) {
          return json(res, 413, { error: error.message });
        }
        if (error instanceof ScanUnavailableError) {
          return json(res, 503, { error: error.message }, { 'retry-after': '30' });
        }
        console.error('[scanner] unhandled request error:', error);
        return json(res, 500, { error: 'The scanner is temporarily unavailable.' });
      }
    })();
  });
};
