import 'server-only';

import type { ScannerFilterState, ScannerLocalSeriesCoverage, ScannerRow } from '@/lib/scanner';
import { readApiErrorMessage } from './api-error.ts';
import type { ServerDiagnosticCode } from './server-error-diagnostics';

/**
 * Client for the local scanner engine (`services/scanner`).
 *
 * It replaces the two live `scanner.tradingview.com/america/scan` calls this module used to make on
 * every request. The service answers from the market-data lake's precomputed snapshot plus a
 * fundamentals table it refreshes in the background, so no user request waits on a third party.
 *
 * Modelled on `lib/market-data.ts`: the boundary is mandatory, the payload is validated strictly,
 * and a failure is surfaced rather than papered over with a direct provider call.
 */

const SCANNER_URL = process.env.SCANNER_URL?.replace(/\/+$/, '');
const SCANNER_TIMEOUT_MS = Number(process.env.SCANNER_TIMEOUT_MS ?? 20_000) || 20_000;

export type ScannerServiceVenue = 'stocks' | 'indices';

export class ScannerServiceError extends Error {
  readonly status: number;
  readonly diagnosticCode: ServerDiagnosticCode;

  constructor(
    message: string,
    status: number,
    diagnosticCode: ServerDiagnosticCode = 'SCANNER_UPSTREAM_STATUS',
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = 'ScannerServiceError';
    this.status = status;
    this.diagnosticCode = diagnosticCode;
  }
}

export interface ScannerServiceResult {
  rows: ScannerRow[];
  total: number;
  warnings: string[];
  asOf: number | null;
  universe: number;
  /** Null when this scan rebuilt no per-scan condition, so there is nothing to be partial about. */
  localSeries: ScannerLocalSeriesCoverage | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The row contract this app depends on. Anything beyond these fields is optional metadata the
 * filters read by name, so it travels as-is; these are the ones whose absence would silently break
 * sorting or the table.
 */
const isScannerServiceRow = (value: unknown): value is ScannerRow =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  typeof value.symbol === 'string' &&
  typeof value.name === 'string' &&
  typeof value.assetGroup === 'string' &&
  typeof value.venue === 'string' &&
  typeof value.price === 'number' &&
  typeof value.changePercent === 'number' &&
  typeof value.volume === 'number' &&
  typeof value.quoteVolume === 'number';

export const isScannerServiceConfigured = () => Boolean(SCANNER_URL);

/**
 * Fetches every row matching a query for one lake venue.
 *
 * `limit: 0` deliberately asks for the whole matching set rather than a page: a query may also
 * select crypto groups the lake does not hold, and the global sort order and page boundaries can
 * only be decided once both sides are in hand. The caller applies the final query pass.
 */
export const fetchScannerServiceRows = async (
  venue: ScannerServiceVenue,
  query: ScannerFilterState,
  options: { strict?: boolean; signal?: AbortSignal; requestId?: string } = {},
): Promise<ScannerServiceResult> => {
  if (!SCANNER_URL) {
    throw new ScannerServiceError('SCANNER_URL is not configured.', 503, 'SCANNER_NOT_CONFIGURED');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SCANNER_TIMEOUT_MS);
  const abort = () => controller.abort();
  options.signal?.addEventListener('abort', abort, { once: true });

  try {
    const response = await fetch(`${SCANNER_URL}/scan`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(options.requestId && /^[a-f0-9-]{36}$/u.test(options.requestId)
          ? { 'x-request-id': options.requestId }
          : {}),
      },
      body: JSON.stringify({ venue, query, offset: 0, limit: 0, strict: options.strict === true }),
      signal: controller.signal,
    });
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      if (response.ok && response.status !== 202) {
        throw new ScannerServiceError(
          'The scanner service returned invalid JSON.',
          502,
          'SCANNER_INVALID_JSON',
          error,
        );
      }
      payload = null;
    }
    if (response.status === 202) {
      throw new ScannerServiceError(
        // The engine names what it is calculating (custom SNR levels, custom price high/low
        // windows); this text stands in only when its answer carries no message.
        readApiErrorMessage(payload, 'Scanner results are being calculated. Retrying shortly.'),
        202,
      );
    }
    if (!response.ok) {
      // The service's own message is the actionable one -- which timeframe is unmaintained, how
      // many candidates a strict scan would need -- so it is passed through rather than replaced.
      throw new ScannerServiceError(
        readApiErrorMessage(payload, `The scanner service returned HTTP ${response.status}.`),
        response.status,
      );
    }
    if (!isRecord(payload) || !Array.isArray(payload.rows) || typeof payload.total !== 'number') {
      throw new ScannerServiceError(
        'The scanner service returned an unexpected payload.',
        502,
        'SCANNER_INVALID_PAYLOAD',
      );
    }
    const rows = payload.rows.filter(isScannerServiceRow);
    if (rows.length !== payload.rows.length) {
      throw new ScannerServiceError(
        'The scanner service returned a malformed row.',
        502,
        'SCANNER_INVALID_ROW',
      );
    }
    const coverage = isRecord(payload.coverage) ? payload.coverage : {};
    // A missing or malformed coverage block must not read as "complete" -- that is the one direction
    // in which being wrong misleads the user about how much of the market was searched.
    const localSeries = isRecord(coverage.localSeries) ? coverage.localSeries : null;
    return {
      rows,
      total: payload.total,
      warnings: Array.isArray(payload.warnings)
        ? payload.warnings.filter((warning): warning is string => typeof warning === 'string')
        : [],
      asOf: typeof coverage.asOf === 'number' ? coverage.asOf : null,
      universe: typeof coverage.universe === 'number' ? coverage.universe : rows.length,
      localSeries:
        localSeries &&
        typeof localSeries.candidates === 'number' &&
        typeof localSeries.evaluated === 'number' &&
        typeof localSeries.complete === 'boolean'
          ? {
              candidates: localSeries.candidates,
              evaluated: localSeries.evaluated,
              complete: localSeries.complete,
            }
          : null,
    };
  } catch (error) {
    if (error instanceof ScannerServiceError || options.signal?.aborted) throw error;
    throw new ScannerServiceError(
      'The scanner connection failed.',
      503,
      controller.signal.aborted ? 'SCANNER_TIMEOUT' : 'SCANNER_TRANSPORT_FAILED',
      error,
    );
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', abort);
  }
};
