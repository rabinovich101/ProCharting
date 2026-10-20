import type { StockInstrument } from '../../../../procharts/features/financials/lib/stock-metrics-entry.ts';

const DEFAULT_API_URL = 'https://procharts.thefiscalwire.com';
const REQUEST_TIMEOUT_MS = 15_000;

export class AssetDetailsRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssetDetailsRequestError';
  }
}

function getDefaultApiUrl(): string {
  const configuredUrl: unknown = process.env.EXPO_PUBLIC_API_URL;
  return typeof configuredUrl === 'string' && configuredUrl.trim()
    ? configuredUrl.trim()
    : DEFAULT_API_URL;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error('Asset details request cancelled.');
  error.name = 'AbortError';
  throw error;
}

/** `details.instrument` as the route writes it, or `null` when absent or not that shape. */
function readInstrument(payload: unknown): StockInstrument | null {
  const instrument =
    isRecord(payload) && isRecord(payload.details) ? payload.details.instrument : null;
  if (!isRecord(instrument) || typeof instrument.type !== 'string') return null;
  const { typespecs } = instrument;
  return Array.isArray(typespecs) && typespecs.every((spec) => typeof spec === 'string')
    ? { type: instrument.type, typespecs }
    : null;
}

/**
 * A stock's TradingView `type` and `typespecs` from the public `/api/asset-details`, which decide
 * Financials or Profile (`getStockMetricsEntry`). `null` when the directory has no typed row.
 *
 * @param symbol The symbol directory's spelling (`BRK.B`): the typed row is found by it, and a
 *   stock's `base` is its symbol, as the website sends it.
 * @throws AbortError when the caller cancels; AssetDetailsRequestError for every other failure.
 */
export async function fetchStockInstrument(
  symbol: string,
  signal?: AbortSignal,
  baseUrl = getDefaultApiUrl(),
): Promise<StockInstrument | null> {
  throwIfAborted(signal);
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, REQUEST_TIMEOUT_MS);
  try {
    const query = new URLSearchParams({ venue: 'stocks', symbol, base: symbol });
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/asset-details?${query}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok)
      throw new AssetDetailsRequestError(`Asset details failed: ${response.status}`);
    return readInstrument(await response.json());
  } catch (error) {
    throwIfAborted(signal);
    if (error instanceof AssetDetailsRequestError) throw error;
    throw new AssetDetailsRequestError('Asset details request failed.');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}
