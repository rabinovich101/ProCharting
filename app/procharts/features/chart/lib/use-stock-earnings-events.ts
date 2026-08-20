'use client';

import { useEffect, useMemo, useState } from 'react';

import {
  getEarningsEventTimestamp,
  getEarningsQueryDateRange,
  getEarningsRefreshDelayMs,
  parseStockEarningsPayload,
  type EarningsCandleLike,
  type EarningsViewRangeLike,
  type StockEarningsEvent,
} from './earnings-events';
import { STOCK_EARNINGS_ENDPOINT, getSymbolVenue, stripExchangePrefix } from './symbol-venue';

export interface StockEarningsPaneInput {
  symbol: string;
  candles: readonly EarningsCandleLike[];
  viewRange: EarningsViewRangeLike;
}

interface StockEarningsRequest {
  key: string;
  symbol: string;
  from: string;
  to: string;
  paneSymbols: string[];
}

const COMPLETED_CACHE_MAX_ENTRIES = 250;
const COMPLETED_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FAILED_REQUEST_RETRY_MS = 60 * 1000;
interface CompletedRequestEntry {
  events: StockEarningsEvent[];
  expiresAt: number;
}

const completedRequestCache = new Map<string, CompletedRequestEntry>();
const inFlightRequestCache = new Map<string, Promise<StockEarningsEvent[]>>();

const setCompletedCacheEntry = (key: string, events: StockEarningsEvent[]) => {
  completedRequestCache.delete(key);
  completedRequestCache.set(key, { events, expiresAt: Date.now() + COMPLETED_CACHE_TTL_MS });
  while (completedRequestCache.size > COMPLETED_CACHE_MAX_ENTRIES) {
    const oldestKey = completedRequestCache.keys().next().value as string | undefined;
    if (oldestKey === undefined) break;
    completedRequestCache.delete(oldestKey);
  }
};

const getCompletedCacheEntry = (key: string, now = Date.now()): StockEarningsEvent[] | null => {
  const entry = completedRequestCache.get(key);
  return entry && entry.expiresAt > now ? entry.events : null;
};

const buildRequests = (panes: readonly StockEarningsPaneInput[]): StockEarningsRequest[] => {
  const requests = new Map<string, StockEarningsRequest>();

  for (const pane of panes) {
    if (getSymbolVenue(pane.symbol) !== 'stocks') continue;
    if (pane.candles.length === 0) continue;
    const symbol = stripExchangePrefix(pane.symbol).trim().toUpperCase();
    if (symbol.length === 0) continue;
    const { from, to } = getEarningsQueryDateRange(pane.candles, pane.viewRange);
    const key = `${symbol}\u0000${from}\u0000${to}`;
    const existing = requests.get(key);
    if (existing) {
      if (!existing.paneSymbols.includes(pane.symbol)) existing.paneSymbols.push(pane.symbol);
      continue;
    }

    requests.set(key, {
      key,
      symbol,
      from,
      to,
      paneSymbols: [pane.symbol],
    });
  }

  return Array.from(requests.values())
    .map((request) => ({ ...request, paneSymbols: request.paneSymbols.toSorted() }))
    .toSorted((left, right) => left.key.localeCompare(right.key));
};

const loadRequest = async (request: StockEarningsRequest): Promise<StockEarningsEvent[]> => {
  const searchParams = new URLSearchParams({
    symbol: request.symbol,
    from: request.from,
    to: request.to,
  });
  const response = await fetch(`${STOCK_EARNINGS_ENDPOINT}?${searchParams}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Stock earnings request failed with ${response.status}.`);
  return parseStockEarningsPayload(await response.json()).filter(
    (event) =>
      event.symbol === request.symbol && event.date >= request.from && event.date <= request.to,
  );
};

const getOrLoadRequest = (request: StockEarningsRequest): Promise<StockEarningsEvent[]> => {
  const completed = getCompletedCacheEntry(request.key);
  if (completed) return Promise.resolve(completed);
  completedRequestCache.delete(request.key);

  const inFlight = inFlightRequestCache.get(request.key);
  if (inFlight) return inFlight;

  const promise = loadRequest(request)
    .then((events) => {
      setCompletedCacheEntry(request.key, events);
      return events;
    })
    .finally(() => {
      inFlightRequestCache.delete(request.key);
    });
  inFlightRequestCache.set(request.key, promise);
  return promise;
};

const mergeEvents = (
  current: readonly StockEarningsEvent[],
  incoming: readonly StockEarningsEvent[],
): StockEarningsEvent[] => {
  if (current.length === 0) return [...incoming];
  const merged = new Map<string, StockEarningsEvent>();
  for (const event of current) {
    merged.set(
      `${event.symbol}\u0000${event.date}\u0000${event.year ?? ''}\u0000${event.quarter ?? ''}`,
      event,
    );
  }
  for (const event of incoming) {
    merged.set(
      `${event.symbol}\u0000${event.date}\u0000${event.year ?? ''}\u0000${event.quarter ?? ''}`,
      event,
    );
  }
  return Array.from(merged.values()).toSorted(
    (left, right) => getEarningsEventTimestamp(left) - getEarningsEventTimestamp(right),
  );
};

export const useStockEarningsEvents = (
  panes: readonly StockEarningsPaneInput[],
): Record<string, StockEarningsEvent[]> => {
  const requestSignature = JSON.stringify(buildRequests(panes));
  const requests = useMemo(
    () => JSON.parse(requestSignature) as StockEarningsRequest[],
    [requestSignature],
  );
  const [cacheVersion, setCacheVersion] = useState(0);
  const [refreshVersion, setRefreshVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;

    void Promise.all(
      requests.map(async (request) => {
        try {
          await getOrLoadRequest(request);
          if (cancelled) return;
          setCacheVersion((current) => current + 1);
        } catch {
          if (cancelled) return;
          // Earnings are optional chart metadata; a provider failure must not break the chart.
        }
      }),
    ).then(() => {
      if (cancelled) return;
      const now = Date.now();
      const refreshDelay = getEarningsRefreshDelayMs(
        requests.map((request) => completedRequestCache.get(request.key)?.expiresAt),
        now,
        FAILED_REQUEST_RETRY_MS,
      );
      if (refreshDelay !== null) {
        refreshTimer = setTimeout(() => setRefreshVersion((current) => current + 1), refreshDelay);
      }
    });

    return () => {
      cancelled = true;
      if (refreshTimer !== null) clearTimeout(refreshTimer);
    };
  }, [refreshVersion, requests]);

  return useMemo(() => {
    const byPaneSymbol: Record<string, StockEarningsEvent[]> = {};
    for (const request of requests) {
      const events = getCompletedCacheEntry(request.key) ?? [];
      for (const paneSymbol of request.paneSymbols) {
        byPaneSymbol[paneSymbol] = mergeEvents(byPaneSymbol[paneSymbol] ?? [], events);
      }
    }
    return byPaneSymbol;
  }, [cacheVersion, requests]);
};
