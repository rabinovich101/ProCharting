import { useEffect, useState } from 'react';

import {
  SESSION_VOLUME_PROFILE_MAX_SESSIONS,
  SESSION_VOLUME_PROFILE_SOURCE_TIMEFRAME,
} from '@/lib/sessionVolumeProfile';

import { fetchMarketCandleBatch, type MarketCandleBatch } from '../services/market-data';
import type { Candle } from '../types/market';
import type { CandleRequestPool } from './candle-request-pool';

interface SourceRequest {
  symbol: string;
  refreshNonce: number;
}

interface SourceState {
  key: string;
  bySymbol: Record<string, readonly Candle[]>;
}

const EMPTY_SOURCES: Record<string, readonly Candle[]> = {};

const PAGE_SIZE = 1000;
const HOURS_PER_SESSION = 24;
/** Enough pages to reach the session budget at the smallest venue page size. */
const MAX_PAGES = Math.ceil((SESSION_VOLUME_PROFILE_MAX_SESSIONS * HOURS_PER_SESSION) / PAGE_SIZE);
const REFRESH_INTERVAL_MS = 60_000;

/**
 * Hourly bars for panes coarser than 1h, so the Session Volume Profile chart style can resolve
 * a session's rows from something finer than the bars on screen. Separate from the pane's own
 * load because the interval is deliberately not the pane's; shared through the same request
 * pool so two panes on one symbol fetch once.
 *
 * Pages land progressively: the newest page covers the view a chart normally opens on, and the
 * older ones fill in behind it rather than holding every profile back until the budget is met.
 */
export function useSessionVolumeProfileSources(
  requests: readonly SourceRequest[],
  pool: CandleRequestPool<MarketCandleBatch>
): Record<string, readonly Candle[]> {
  const key = JSON.stringify(requests);
  const [state, setState] = useState<SourceState>({ key: '', bySymbol: EMPTY_SOURCES });

  useEffect(() => {
    // Built locally from the typed requests above, never read from storage or the network.
    const activeRequests = JSON.parse(key) as SourceRequest[];
    const symbols = Array.from(new Set(activeRequests.map((request) => request.symbol)));
    if (symbols.length === 0) return;

    const controller = new AbortController();
    const bySymbol: Record<string, readonly Candle[]> = {};
    let running = false;

    const publish = () => {
      if (!controller.signal.aborted) setState({ key, bySymbol: { ...bySymbol } });
    };

    const fetchPage = (symbol: string, endTime?: number) =>
      pool.acquire(
        `${symbol}\u0000${SESSION_VOLUME_PROFILE_SOURCE_TIMEFRAME}\u0000svp\u0000${endTime ?? 'latest'}`,
        controller.signal,
        (signal) =>
          fetchMarketCandleBatch(symbol, SESSION_VOLUME_PROFILE_SOURCE_TIMEFRAME, {
            limit: PAGE_SIZE,
            endTime,
            signal,
          })
      );

    const loadSymbol = async (symbol: string) => {
      const pages: Candle[][] = [];
      let endTime: number | undefined;

      for (let page = 0; page < MAX_PAGES; page += 1) {
        controller.signal.throwIfAborted();
        const batch = await fetchPage(symbol, endTime);
        controller.signal.throwIfAborted();

        const first = batch.candles[0];
        const last = batch.candles[batch.candles.length - 1];
        if (!first || !last) break;
        // A page that did not move backwards would loop forever on a feed that clamps endTime.
        if (endTime !== undefined && last.time > endTime) break;

        pages.push(batch.candles);
        bySymbol[symbol] = pages.slice().reverse().flat();
        publish();

        const barsLoaded = pages.reduce((sum, candles) => sum + candles.length, 0);
        if (barsLoaded >= SESSION_VOLUME_PROFILE_MAX_SESSIONS * HOURS_PER_SESSION) break;
        endTime = first.time - 1;
      }
    };

    const refreshTail = async (symbol: string) => {
      const previous = bySymbol[symbol];
      if (!previous || previous.length === 0) return;
      const batch = await fetchPage(symbol);
      controller.signal.throwIfAborted();
      if (batch.candles.length === 0) return;

      const oldest = batch.candles[0]!.time;
      bySymbol[symbol] = [
        ...previous.filter((candle) => candle.time < oldest),
        ...batch.candles,
      ];
      publish();
    };

    const run = async () => {
      if (running || document.hidden) return;
      running = true;
      await Promise.all(
        symbols.map(async (symbol) => {
          try {
            if (bySymbol[symbol]) await refreshTail(symbol);
            else await loadSymbol(symbol);
          } catch {
            // A failed page leaves whatever already arrived on screen; the profiles that did
            // build are still correct, and dropping them would flicker the whole pane.
          }
        })
      );
      running = false;
    };

    void run();
    const timer = window.setInterval(() => void run(), REFRESH_INTERVAL_MS);
    const handleVisibilityChange = () => {
      if (!document.hidden) void run();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [key, pool]);

  return state.key === key ? state.bySymbol : EMPTY_SOURCES;
}
