import type { StockTick } from '../../../lib/stock-ticks.ts';
import type { FinancialsAccessTokenReader } from '../../financials/types';
import {
  STOCK_STREAM_REJECTION_RETRY_MS,
  STOCK_STREAM_SUBSCRIPTION_DELAY_MS,
} from './stock-stream-connection.ts';
import { STOCK_TICKS_ENDPOINT } from './symbol-venue.ts';

/** The relay sends a heartbeat every 20s; three missed ones mean the connection is dead. */
export const STOCK_TICKS_SILENCE_MS = 60_000;

const isStockTick = (value: unknown): value is StockTick => {
  if (typeof value !== 'object' || value === null) return false;
  const { symbol, price, time, session } = value as Record<keyof StockTick, unknown>;
  return (
    typeof symbol === 'string' &&
    typeof price === 'number' &&
    Number.isFinite(price) &&
    typeof time === 'number' &&
    Number.isFinite(time) &&
    (session === 'pre' || session === 'regular' || session === 'post')
  );
};

const readStockTicks = (event: string): StockTick[] => {
  if (!event.startsWith('data: ')) return [];
  try {
    const payload = JSON.parse(event.slice('data: '.length)) as { ticks?: unknown } | null;
    return Array.isArray(payload?.ticks) ? payload.ticks.filter(isStockTick) : [];
  } catch {
    return [];
  }
};

/**
 * Reads the tick relay with the account's Bearer token, which an EventSource cannot send. The
 * poll stands in while there is no connection, so failures are retried and not reported.
 *
 * @param retryState Kept by the caller, so an edit of the list does not skip a refusal's wait.
 */
export const connectStockTicks = ({
  symbols,
  getAccessToken,
  onTick,
  retryState,
}: {
  symbols: readonly string[];
  getAccessToken: FinancialsAccessTokenReader;
  onTick: (tick: StockTick) => void;
  retryState: { retryAfter: number };
}): { close: () => void } => {
  const url = `${STOCK_TICKS_ENDPOINT}?${new URLSearchParams({ symbols: symbols.join(',') })}`;
  const closed = new AbortController();
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;

  const request = async (signal: AbortSignal, forceRefresh: boolean): Promise<Response | null> => {
    const token = await getAccessToken({ forceRefresh });
    if (token === null || signal.aborted) return null;
    const response = await fetch(url, {
      signal,
      headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    return response.status === 401 && !forceRefresh ? request(signal, true) : response;
  };

  /** Resolves when the connection is over: true when the relay refused it. */
  const run = async (): Promise<boolean> => {
    const attempt = new AbortController();
    const abort = () => attempt.abort();
    closed.signal.addEventListener('abort', abort, { once: true });
    let silenceTimer: ReturnType<typeof setTimeout> | undefined;
    const watchSilence = () => {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(abort, STOCK_TICKS_SILENCE_MS);
    };
    try {
      watchSilence();
      const response = await request(attempt.signal, false);
      if (!response?.ok || !response.body) return true;
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffered = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done || attempt.signal.aborted) return false;
        failures = 0;
        watchSilence();
        const events = (buffered + value).split('\n\n');
        buffered = events.pop() ?? '';
        for (const event of events) readStockTicks(event).forEach(onTick);
      }
    } catch {
      return false;
    } finally {
      clearTimeout(silenceTimer);
      closed.signal.removeEventListener('abort', abort);
      attempt.abort();
    }
  };

  const connect = async () => {
    const wasRefused = await run();
    if (closed.signal.aborted) return;
    const delay = wasRefused
      ? STOCK_STREAM_REJECTION_RETRY_MS
      : Math.min(1_000 * 2 ** Math.min(failures, 6), STOCK_STREAM_REJECTION_RETRY_MS);
    failures += 1;
    const retryDelay = delay + Math.floor(Math.random() * delay * 0.1);
    if (wasRefused) retryState.retryAfter = Date.now() + retryDelay;
    retryTimer = setTimeout(() => void connect(), retryDelay);
  };

  retryTimer = setTimeout(
    () => void connect(),
    Math.max(STOCK_STREAM_SUBSCRIPTION_DELAY_MS, retryState.retryAfter - Date.now()),
  );
  return {
    close: () => {
      clearTimeout(retryTimer);
      closed.abort();
    },
  };
};
