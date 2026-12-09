import { logProjectEvent } from '@/lib/project-logger';
import { NETWORK_CODES } from '@/lib/server-error-diagnostics';
import { YahooSymbolNotFoundError } from './_lib';

/**
 * Why a requested symbol got no snapshot.
 *
 * `not_found` and `no_quote_baseline` are Yahoo's own answers and repeat on every retry: Yahoo does
 * not know the symbol, or publishes no regular price and official previous close for it (listings
 * it serves only at daily granularity, sub-penny quotes rounded to 0, stub metadata of delisted
 * names). `upstream_error` is a timeout, a network failure, another HTTP status or an unreadable
 * body: a provider that may answer on a retry.
 */
export type StockSnapshotFailureReason = 'not_found' | 'no_quote_baseline' | 'upstream_error';

export interface StockSnapshotFailure {
  symbol: string;
  reason: StockSnapshotFailureReason;
  /**
   * `upstream_error` only: `timeout`, `network`, `http_<status>` or `other`. A `network` failure
   * whose cause carries a known transport code reads `network:<code>`, e.g.
   * `network:UND_ERR_CONNECT_TIMEOUT` for undici's 10 s connect-and-TLS timeout.
   */
  upstream?: string;
}

/** Yahoo answered without the regular price and official previous close a daily return needs. */
export class StockQuoteBaselineError extends Error {}

const describeUpstreamError = (error: unknown): string => {
  if (!(error instanceof Error)) return 'other';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timeout';
  if ('status' in error && typeof error.status === 'number') return `http_${error.status}`;
  if (error.name !== 'TypeError') return 'other';
  // undici rejects every transport failure as `TypeError: fetch failed` and names it in the cause.
  const cause: unknown = error.cause;
  const code =
    cause instanceof Error && 'code' in cause && typeof cause.code === 'string'
      ? cause.code
      : undefined;
  return code && NETWORK_CODES.has(code) ? `network:${code}` : 'network';
};

export const describeSnapshotFailure = (symbol: string, error: unknown): StockSnapshotFailure => {
  if (error instanceof YahooSymbolNotFoundError) return { symbol, reason: 'not_found' };
  if (error instanceof StockQuoteBaselineError) return { symbol, reason: 'no_quote_baseline' };
  return { symbol, reason: 'upstream_error', upstream: describeUpstreamError(error) };
};

export const SNAPSHOT_FAILURE_SUMMARY_MS = 15 * 60_000;
const SNAPSHOT_FAILURE_SAMPLE_LIMIT = 10;

interface SnapshotFailureSummary {
  startedAt: number;
  timer: ReturnType<typeof setTimeout>;
  responses: Record<string, number>;
  failedSymbols: Record<StockSnapshotFailureReason, number>;
  samples: Record<StockSnapshotFailureReason, string[]>;
  upstreamErrors: Record<string, number>;
}

let openSummary: SnapshotFailureSummary | null = null;

/**
 * Writes the open window as one warn line and clears it.
 * @returns The logged context, or null when no failure was recorded since the last flush.
 */
export const flushSnapshotFailureSummary = (): Record<string, unknown> | null => {
  const summary = openSummary;
  openSummary = null;
  if (!summary) return null;
  clearTimeout(summary.timer);
  const context = {
    windowStartedAt: new Date(summary.startedAt).toISOString(),
    windowMs: Date.now() - summary.startedAt,
    responses: summary.responses,
    failedSymbols: summary.failedSymbols,
    samples: summary.samples,
    upstreamErrors: summary.upstreamErrors,
  };
  logProjectEvent(
    'warn',
    'stock_snapshot_failures',
    'Some requested stock symbols had no snapshot.',
    context,
  );
  return context;
};

/**
 * Counts failed symbols into one summary line per window instead of a line per request: the
 * data-quality auditor alone asks for about a thousand unquotable symbols a day, and the log
 * archive keeps 1,000 lines per service.
 *
 * @param status - The status the request was answered with: 200 (partial or stale), 404 or 502.
 */
export const recordSnapshotFailures = (
  failures: readonly StockSnapshotFailure[],
  status: number,
): void => {
  if (failures.length === 0) return;
  if (!openSummary) {
    const timer = setTimeout(flushSnapshotFailureSummary, SNAPSHOT_FAILURE_SUMMARY_MS);
    // A summary waiting to be written must not hold a draining release open.
    if (typeof timer === 'object') timer.unref();
    openSummary = {
      startedAt: Date.now(),
      timer,
      responses: {},
      failedSymbols: { not_found: 0, no_quote_baseline: 0, upstream_error: 0 },
      samples: { not_found: [], no_quote_baseline: [], upstream_error: [] },
      upstreamErrors: {},
    };
  }
  const summary = openSummary;
  summary.responses[status] = (summary.responses[status] ?? 0) + 1;
  for (const failure of failures) {
    summary.failedSymbols[failure.reason] += 1;
    const samples = summary.samples[failure.reason];
    if (samples.length < SNAPSHOT_FAILURE_SAMPLE_LIMIT && !samples.includes(failure.symbol)) {
      samples.push(failure.symbol);
    }
    if (failure.upstream) {
      summary.upstreamErrors[failure.upstream] = (summary.upstreamErrors[failure.upstream] ?? 0) + 1;
    }
  }
};
