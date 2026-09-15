import type { Venue } from '../../watchlist/api/watchlist-api';
import type { Candle } from '../types/chart';

const DEFAULT_API_URL = 'https://procharts.thefiscalwire.com';
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * History endpoints. Both answer with an array of candle tuples, but the stocks lake
 * returns numbers while Binance returns its OHLCV as strings.
 */
const VENUE_PATHS: Readonly<Record<Venue, string>> = {
  stocks: '/api/stocks',
  binance: '/api/binance',
};

export class ChartRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChartRequestError';
  }
}

function getDefaultApiUrl(): string {
  const configuredUrl: unknown = process.env.EXPO_PUBLIC_API_URL;
  return typeof configuredUrl === 'string' && configuredUrl.trim()
    ? configuredUrl.trim()
    : DEFAULT_API_URL;
}

/** Binance sends OHLC as strings; the stocks lake sends numbers. Accept either, trust neither. */
function readNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * @returns The candles a tuple describes, or null when any field is missing or
 *   nonsensical. A partial candle is dropped rather than drawn at zero.
 */
function readCandle(entry: unknown): Candle | null {
  if (!Array.isArray(entry) || entry.length < 5) return null;
  const time = readNumber(entry[0]);
  const open = readNumber(entry[1]);
  const high = readNumber(entry[2]);
  const low = readNumber(entry[3]);
  const close = readNumber(entry[4]);
  if (time === null || open === null || high === null || low === null || close === null) return null;
  if (time <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0) return null;
  if (high < low) return null;
  return { time, open, high, low, close };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error('Chart request cancelled.');
  error.name = 'AbortError';
  throw error;
}

/**
 * Fetch one symbol's candles for one interval.
 *
 * @throws AbortError when the caller cancels, ChartRequestError for every other
 *   failure, so the screen can tell "you moved on" from "this did not work".
 */
export async function fetchCandles(
  request: { venue: Venue; symbol: string; interval: string; limit: number },
  signal?: AbortSignal,
  baseUrl = getDefaultApiUrl(),
): Promise<Candle[]> {
  throwIfAborted(signal);
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, REQUEST_TIMEOUT_MS);
  try {
    const query = new URLSearchParams({
      symbol: request.symbol,
      interval: request.interval,
      limit: String(request.limit),
    });
    const response = await fetch(
      `${baseUrl.replace(/\/+$/, '')}${VENUE_PATHS[request.venue]}?${query.toString()}`,
      { signal: controller.signal, headers: { Accept: 'application/json' } },
    );
    if (!response.ok) throw new ChartRequestError(`History request failed: ${response.status}`);
    const payload: unknown = await response.json();
    if (!Array.isArray(payload)) throw new ChartRequestError('History response was not candles.');
    const candles: Candle[] = [];
    for (const entry of payload) {
      const candle = readCandle(entry);
      if (candle) candles.push(candle);
    }
    // The lake answers oldest-first, but a sorted series is what the renderer assumes.
    candles.sort((first, second) => first.time - second.time);
    return candles;
  } catch (error) {
    throwIfAborted(signal);
    if (error instanceof Error && error.name === 'AbortError') throw error;
    if (error instanceof ChartRequestError) throw error;
    throw new ChartRequestError('History request failed.');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}
