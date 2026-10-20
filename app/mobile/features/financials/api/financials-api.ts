import type { FinancialsAnswer } from '../../../../procharts/features/financials/lib/financials-poll.ts';

const DEFAULT_API_URL = 'https://procharts.thefiscalwire.com';
const REQUEST_TIMEOUT_MS = 15_000;
const FINANCIALS_PATH = '/api/financials';

/** One `/api/financials` answer as the shared classifier reads it, plus its revalidation tag. */
export interface FinancialsHttpAnswer extends FinancialsAnswer {
  /** The body's sha256 tag on a 200 or 304, `null` on any other status. */
  etag: string | null;
}

export interface FinancialsRequest {
  /** `STOCK:<SYM>`: a bare symbol reads as Binance and is answered `unsupported-instrument`. */
  chartKey: string;
  accessToken: string;
  /** The tag of the body the caller holds; when it still matches, the route answers 304. */
  etag: string | null;
}

export class FinancialsRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FinancialsRequestError';
  }
}

function getDefaultApiUrl(): string {
  const configuredUrl: unknown = process.env.EXPO_PUBLIC_API_URL;
  return typeof configuredUrl === 'string' && configuredUrl.trim()
    ? configuredUrl.trim()
    : DEFAULT_API_URL;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error('Financials request cancelled.');
  error.name = 'AbortError';
  throw error;
}

/**
 * One signed-in `GET /api/financials`. Every status comes back as an answer for
 * `classifyFinancialsAnswer`: only a 200 or 202 body is read, and a 304 has none, so the caller
 * reuses the body it holds for `etag`.
 *
 * @throws AbortError when the caller cancels; FinancialsRequestError on a timeout or a network
 *   failure, so a poll can tell "you moved on" from "this did not work".
 */
export async function fetchFinancialsAnswer(
  request: FinancialsRequest,
  signal?: AbortSignal,
  baseUrl = getDefaultApiUrl(),
): Promise<FinancialsHttpAnswer> {
  throwIfAborted(signal);
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, REQUEST_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${request.accessToken}`,
    };
    if (request.etag !== null) headers['If-None-Match'] = request.etag;
    const response = await fetch(
      `${baseUrl.replace(/\/+$/, '')}${FINANCIALS_PATH}?symbol=${encodeURIComponent(request.chartKey)}`,
      { signal: controller.signal, headers, credentials: 'omit', cache: 'no-store' },
    );
    const body: unknown =
      response.status === 200 || response.status === 202
        ? await response.json().catch(() => undefined)
        : undefined;
    return {
      status: response.status,
      body,
      retryAfter: response.headers.get('retry-after'),
      stale: response.headers.get('x-financials-stale') === '1',
      etag:
        response.status === 200 || response.status === 304 ? response.headers.get('etag') : null,
    };
  } catch {
    throwIfAborted(signal);
    throw new FinancialsRequestError(
      controller.signal.aborted ? 'Financials request timed out.' : 'Financials request failed.',
    );
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}
