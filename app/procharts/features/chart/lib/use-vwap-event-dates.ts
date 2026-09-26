import { useEffect, useRef, useState } from 'react';

import type { VwapEventDates } from '@/lib/indicators';
import { STOCK_EVENTS_ENDPOINT } from './symbol-venue';

type EventDatesBySymbol = Record<string, VwapEventDates>;

export interface VwapEventDatesAnswer {
  dates: VwapEventDates;
  /** False when the route named a list it could not read (`unavailable`); ask again later. */
  isComplete: boolean;
}

export interface VwapEventDatesCache {
  /** Symbols whose last answer had every list. Asked again once VWAP_EVENT_DATES_REFRESH_MS old. */
  complete: EventDatesBySymbol;
  /** The newest dates per symbol, complete or not. One object per symbol while its dates hold. */
  latest: EventDatesBySymbol;
  /** When each symbol was last requested, in `Date.now()` milliseconds. */
  requestedAt: Record<string, number>;
}

/**
 * Waits before each retry of a symbol whose answer failed or was partial. The first is longer
 * than the route's 60s upstream-failure backoff, so a retry can reach the upstream again.
 */
export const VWAP_EVENT_DATES_RETRY_DELAYS_MS = [90_000, 180_000, 360_000, 720_000] as const;

/**
 * How long a complete answer is used before it is asked again: the route's own freshness
 * (`STOCK_EVENTS_FRESH_MS`), so an 8-K filed after the chart opened reaches an open chart.
 */
export const VWAP_EVENT_DATES_REFRESH_MS = 60 * 60_000;

const EMPTY_EVENT_DATES: EventDatesBySymbol = {};
const EVENT_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const readEventDates = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter(
        (date): date is string => typeof date === 'string' && EVENT_DATE_PATTERN.test(date),
      )
    : [];

const haveSameEventDates = (left: VwapEventDates, right: VwapEventDates) =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * One stock's event dates from `GET /api/stocks/events?symbol=<chart symbol>`, which answers
 * `{ symbol, timeZone, earnings, dividends, splits, unavailable? }` with exchange-local
 * 'YYYY-MM-DD' dates. A 200 can be partial: `unavailable` names lists whose upstream failed with
 * nothing cached, sent as empty arrays. Any non-2xx answer rejects; the caller treats that as
 * "no events" for now.
 */
export const fetchVwapEventDates = async (
  symbol: string,
  signal: AbortSignal,
): Promise<VwapEventDatesAnswer> => {
  const response = await fetch(`${STOCK_EVENTS_ENDPOINT}?symbol=${encodeURIComponent(symbol)}`, {
    signal,
  });
  if (!response.ok) throw new Error(`Stock events answered ${response.status}.`);
  const payload = (await response.json()) as Partial<
    Record<keyof VwapEventDates | 'unavailable', unknown>
  > | null;
  return {
    dates: {
      earnings: readEventDates(payload?.earnings),
      dividends: readEventDates(payload?.dividends),
      splits: readEventDates(payload?.splits),
    },
    isComplete: !(Array.isArray(payload?.unavailable) && payload.unavailable.length > 0),
  };
};

/**
 * Fetches every requested symbol that has no complete answer from the last
 * VWAP_EVENT_DATES_REFRESH_MS, stores what arrives in `cache` and calls `publish`. Symbols still
 * failed or partial are asked again after each of VWAP_EVENT_DATES_RETRY_DELAYS_MS, then left as
 * they are; complete ones are asked again once their answer is VWAP_EVENT_DATES_REFRESH_MS old.
 * Returns the cancel, which aborts the requests in flight and the pending retry and refresh.
 */
export const syncVwapEventDates = (
  cache: VwapEventDatesCache,
  requested: readonly string[],
  publish: () => void,
): (() => void) => {
  const controller = new AbortController();
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;

  const load = async (attempt: number) => {
    const now = Date.now();
    const pending = requested.filter(
      (symbol) =>
        !cache.complete[symbol] ||
        now - (cache.requestedAt[symbol] ?? 0) >= VWAP_EVENT_DATES_REFRESH_MS,
    );
    await Promise.all(
      pending.map(async (symbol) => {
        const previousRequestedAt = cache.requestedAt[symbol];
        cache.requestedAt[symbol] = now;
        try {
          const { dates, isComplete } = await fetchVwapEventDates(symbol, controller.signal);
          // A refresh that comes back partial keeps the complete dates it would replace.
          if (!isComplete && cache.complete[symbol]) return;
          const previous = cache.latest[symbol];
          // Unchanged dates keep their object, which the per-pane indicator cache compares.
          const kept = previous && haveSameEventDates(previous, dates) ? previous : dates;
          cache.latest[symbol] = kept;
          if (isComplete) cache.complete[symbol] = kept;
        } catch {
          // No events yet: the VWAP runs unanchored rather than on dates it could not confirm.
          // A request cancelled by a change of the requested set was never answered, so the
          // next set asks again rather than waiting out the hour.
          if (controller.signal.aborted) cache.requestedAt[symbol] = previousRequestedAt;
        }
      }),
    );
    if (controller.signal.aborted) return;
    publish();
    const retryDelay = VWAP_EVENT_DATES_RETRY_DELAYS_MS[attempt];
    if (retryDelay !== undefined && requested.some((symbol) => !cache.complete[symbol])) {
      retryTimer = setTimeout(() => void load(attempt + 1), retryDelay);
    }
    // Per symbol, so a change of the requested set does not postpone an older answer's refresh.
    const refreshTimes = requested
      .filter((symbol) => cache.complete[symbol])
      .map((symbol) => cache.requestedAt[symbol] + VWAP_EVENT_DATES_REFRESH_MS);
    if (refreshTimes.length > 0) {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(
        () => void load(VWAP_EVENT_DATES_RETRY_DELAYS_MS.length),
        Math.min(...refreshTimes) - Date.now(),
      );
    }
  };

  void load(0);
  return () => {
    controller.abort();
    clearTimeout(retryTimer);
    clearTimeout(refreshTimer);
  };
};

/**
 * Event dates for VWAP's Earnings, Dividends and Splits anchors, per stock symbol. A symbol is
 * fetched once it is requested, shared across panes, and its request is cancelled when no pane
 * asks for it any more. A failed or partial answer is retried on a bounded schedule and whenever
 * the requested set changes; meanwhile the VWAP uses the dates it has, and with none accumulates
 * from the first bar without resets, as Pine does for a symbol with no events. A complete answer
 * is asked again every VWAP_EVENT_DATES_REFRESH_MS while it is requested, and unchanged dates keep
 * their object, so the panes recompute only when a date arrives.
 */
export function useVwapEventDates(symbols: readonly string[]): EventDatesBySymbol {
  const key = JSON.stringify(Array.from(new Set(symbols)).sort());
  const [bySymbol, setBySymbol] = useState<EventDatesBySymbol>(EMPTY_EVENT_DATES);
  // Dates outlive a change of the requested set, so switching the anchor away and back does not
  // refetch a complete answer.
  const cacheRef = useRef<VwapEventDatesCache>({ complete: {}, latest: {}, requestedAt: {} });

  useEffect(() => {
    // The key is produced locally from the typed symbols, never read from storage or the network.
    const requested = JSON.parse(key) as string[];
    const cache = cacheRef.current;
    return syncVwapEventDates(cache, requested, () =>
      setBySymbol((current) =>
        requested.every((symbol) => current[symbol] === cache.latest[symbol])
          ? current
          : { ...cache.latest },
      ),
    );
  }, [key]);

  return bySymbol;
}
