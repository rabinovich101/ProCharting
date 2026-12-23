import { useEffect, useRef, useState } from 'react';

import { buildChartEarnings, type ChartEarningsEvent } from '@/features/chart/lib/chart-earnings';
import { retainRecentSymbols } from '@/features/chart/lib/recent-symbols';
import { FINANCIALS_ENDPOINT } from '@/features/chart/lib/symbol-venue';
import { classifyFinancialsAnswer } from '@/features/financials/lib/financials-poll';
import type { FinancialsAccessTokenReader } from '@/features/financials/types';
import type { FinancialsReady } from '@/types/financials';

export type ChartEarningsBySymbol = Readonly<Record<string, readonly ChartEarningsEvent[]>>;

/**
 * A symbol the worker is still preparing (a 202, or a ready answer still fetching its scan or
 * quote document) is asked again after these waits, the route's Retry-After when longer, and is
 * then left to the hourly refresh. A failed answer takes the same waits.
 */
export const CHART_EARNINGS_RETRY_DELAYS_MS = [10_000, 30_000, 90_000] as const;

/** An open chart asks again this often, so a report that comes out reaches it; unchanged is a 304. */
export const CHART_EARNINGS_REFRESH_MS = 60 * 60_000;

/**
 * The `reader` query parameter of the chart's requests. The route ignores it: it names the markers
 * as the reader, so the chart's requests stay apart from the Financials view's in logs and tests.
 */
export const CHART_EARNINGS_READER = 'chart-earnings';

export interface ChartEarningsEntry {
  events: readonly ChartEarningsEvent[];
  etag: string | null;
  /** `Date.now()` milliseconds when to ask again; `Infinity` for a settled answer (a fund). */
  dueAt: number;
  /** Waits spent since the symbol last settled. */
  retries: number;
}

const EMPTY: ChartEarningsBySymbol = {};

const isPreparing = (response: FinancialsReady) =>
  response.sections.tradingview === 'pending' || response.sections.quote === 'pending';

/**
 * One `/api/financials` request for a chart's markers, under the account's Bearer token. The poll
 * ladder of the Financials view is not run: the chart asks a few times on a fixed schedule and
 * otherwise shows nothing, never an error. A 401 is asked once more with a refreshed session, as
 * the Financials view does.
 */
export const requestChartEarnings = async (
  symbol: string,
  entry: ChartEarningsEntry | undefined,
  getAccessToken: FinancialsAccessTokenReader,
  signal: AbortSignal,
  forceRefresh = false,
): Promise<ChartEarningsEntry> => {
  const kept = { events: entry?.events ?? [], etag: entry?.etag ?? null };
  const retries = entry?.retries ?? 0;
  const settled = (events: readonly ChartEarningsEvent[], etag: string | null, dueAt: number) => ({
    events,
    etag,
    dueAt,
    retries: 0,
  });
  const retry = (minimumMs: number | null, events = kept.events, etag = kept.etag) => {
    const delayMs = CHART_EARNINGS_RETRY_DELAYS_MS[retries];
    return delayMs === undefined
      ? settled(events, etag, Date.now() + CHART_EARNINGS_REFRESH_MS)
      : {
          events,
          etag,
          dueAt: Date.now() + Math.max(delayMs, minimumMs ?? 0),
          retries: retries + 1,
        };
  };

  const query = `symbol=${encodeURIComponent(symbol)}&reader=${CHART_EARNINGS_READER}`;
  let response: Response;
  try {
    const token = await getAccessToken({ forceRefresh });
    if (token === null) return settled([], null, Infinity);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    };
    if (kept.etag !== null) headers['If-None-Match'] = kept.etag;
    response = await fetch(`${FINANCIALS_ENDPOINT}?${query}`, { signal, headers, cache: 'no-store' });
  } catch (error) {
    if (signal.aborted) throw error;
    return retry(null);
  }
  if (response.status === 304)
    return settled(kept.events, kept.etag, Date.now() + CHART_EARNINGS_REFRESH_MS);

  const body: unknown =
    response.status === 200 || response.status === 202
      ? await response.json().catch(() => undefined)
      : undefined;
  const stale = response.headers.get('x-financials-stale') === '1';
  const step = classifyFinancialsAnswer(
    { status: response.status, body, retryAfter: response.headers.get('retry-after'), stale },
    { readyAnswers: 0 },
  );
  switch (step.kind) {
    case 'ready': {
      const etag = response.headers.get('etag');
      // Funds have no earnings. Keep the result until eviction or an account change.
      if (step.response.viewKind !== 'company') return settled([], etag, Infinity);
      const events = buildChartEarnings(step.response);
      return !stale && isPreparing(step.response)
        ? retry(null, events, etag)
        : settled(events, etag, Date.now() + CHART_EARNINGS_REFRESH_MS);
    }
    case 'pending':
    case 'rate-limited':
      return retry(step.retryAfterMs);
    case 'unavailable':
      // An unlisted symbol, or one with no documents: nothing to mark while cached.
      return settled([], null, Infinity);
    case 'unauthorized':
      // Asked once more with a refreshed session. Refused again: keep what is shown and ask at the
      // hourly refresh; signing out empties the markers through the account, not here.
      return forceRefresh
        ? settled(kept.events, kept.etag, Date.now() + CHART_EARNINGS_REFRESH_MS)
        : requestChartEarnings(symbol, entry, getAccessToken, signal, true);
    case 'failed':
      return retry(null);
  }
};

/**
 * Asks for every requested symbol that is due, publishes, and waits for the next one due.
 * Returns the cancel, which aborts the requests in flight and the pending wait.
 */
const syncChartEarnings = (
  entries: Map<string, ChartEarningsEntry>,
  requested: readonly string[],
  getAccessToken: FinancialsAccessTokenReader,
  publish: () => void,
): (() => void) => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const run = async () => {
    const now = Date.now();
    const due = requested.filter((symbol) => (entries.get(symbol)?.dueAt ?? 0) <= now);
    await Promise.all(
      due.map(async (symbol) => {
        try {
          const entry = await requestChartEarnings(
            symbol,
            entries.get(symbol),
            getAccessToken,
            controller.signal,
          );
          if (controller.signal.aborted) return;
          entries.set(symbol, entry);
          retainRecentSymbols(entries, requested);
        } catch {
          // Cancelled: the next sync asks again.
        }
      }),
    );
    if (controller.signal.aborted) return;
    publish();
    const nextDueAt = Math.min(
      ...requested.map((symbol) => entries.get(symbol)?.dueAt ?? Infinity),
    );
    if (Number.isFinite(nextDueAt)) {
      timer = setTimeout(() => void run(), Math.max(0, nextDueAt - Date.now()));
    }
  };

  void run();
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
};

/**
 * The earnings markers of each requested stock symbol, from the signed-in `/api/financials` answer
 * (design/DESIGN.md § Chart earnings markers). One request per symbol, shared by every pane, kept
 * across changes of the requested set and dropped when the account changes. Signed out, nothing
 * is asked and nothing is returned.
 */
export function useChartEarnings(
  symbols: readonly string[],
  getAccessToken: FinancialsAccessTokenReader,
  accountId: string | null,
): ChartEarningsBySymbol {
  const key = JSON.stringify(Array.from(new Set(symbols)).sort());
  const [published, setPublished] = useState<{
    accountId: string | null;
    bySymbol: ChartEarningsBySymbol;
  }>({ accountId: null, bySymbol: EMPTY });
  const cacheRef = useRef<{ accountId: string | null; entries: Map<string, ChartEarningsEntry> }>({
    accountId: null,
    entries: new Map(),
  });
  // Read through a ref: a new reader identity must not cancel the requests in flight.
  const getAccessTokenRef = useRef(getAccessToken);
  getAccessTokenRef.current = getAccessToken;

  useEffect(() => {
    if (cacheRef.current.accountId !== accountId) {
      cacheRef.current = { accountId, entries: new Map() };
      setPublished({ accountId, bySymbol: EMPTY });
    }
    if (accountId === null) return undefined;
    // The key is produced locally from the panes' symbols, never read from storage or the network.
    const requested = JSON.parse(key) as string[];
    // No stock pane: nothing to ask, and no publish (a new state object re-renders the workspace).
    if (requested.length === 0) return undefined;
    const { entries } = cacheRef.current;
    retainRecentSymbols(entries, requested);
    return syncChartEarnings(
      entries,
      requested,
      (options) => getAccessTokenRef.current(options),
      () =>
        setPublished((current) => {
          const unchanged =
            current.accountId === accountId &&
            Object.keys(current.bySymbol).length === entries.size &&
            Array.from(entries).every(([symbol, entry]) => current.bySymbol[symbol] === entry.events);
          if (unchanged) return current;
          const bySymbol: Record<string, readonly ChartEarningsEvent[]> = {};
          for (const [symbol, entry] of entries) bySymbol[symbol] = entry.events;
          return { accountId, bySymbol };
        }),
    );
  }, [key, accountId]);

  return accountId !== null && published.accountId === accountId ? published.bySymbol : EMPTY;
}
