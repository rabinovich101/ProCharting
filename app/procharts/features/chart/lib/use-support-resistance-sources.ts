import { useEffect, useState } from 'react';

import {
  aggregateSupportResistanceCandles,
  type SupportResistanceTimeframe,
} from '../../../../../packages/scanner-core/src/multi-timeframe-support-resistance.ts';
import { fetchMarketCandleBatch, type MarketCandleBatch } from '../services/market-data';
import {
  loadSupportResistanceHistory,
  SUPPORT_RESISTANCE_HISTORY_PAGE_SIZE,
} from '../services/support-resistance-history';
import type { Candle } from '../types/market';
import type { CandleRequestPool } from './candle-request-pool';
import { replaceCanonicalCandleSeriesSuffix } from './candle-series';

type Sources = Record<SupportResistanceTimeframe, readonly Candle[]>;
interface SourceRequest {
  symbol: string;
  refreshNonce: number;
}
interface SourceState {
  key: string;
  bySymbol: Record<string, Sources>;
}

const EMPTY_SOURCES: Record<string, Sources> = {};

/** Shares source history across panes, cancels retired symbols, and refreshes only visible work. */
export function useSupportResistanceSources(
  requests: readonly SourceRequest[],
  pool: CandleRequestPool<MarketCandleBatch>,
): Record<string, Sources> {
  const key = JSON.stringify(requests);
  const [state, setState] = useState<SourceState>({ key: '', bySymbol: EMPTY_SOURCES });

  useEffect(() => {
    // The key is produced locally from the typed requests, never read from storage or the network.
    const activeRequests = JSON.parse(key) as SourceRequest[];
    const symbols = Array.from(new Set(activeRequests.map((request) => request.symbol)));
    if (symbols.length === 0) return;
    const controller = new AbortController();
    const bySymbol: Record<string, Sources> = {};
    let running = false;
    const fetchSources = async () => {
      if (running || document.hidden) return;
      running = true;
      await Promise.all(
        symbols.map(async (symbol) => {
          try {
            const previous = bySymbol[symbol];
            const fetchPage = (endTime?: number) =>
              pool.acquire(
                `${symbol}\u00001d\u0000snr\u0000${endTime ?? 'latest'}`,
                controller.signal,
                (signal) =>
                  fetchMarketCandleBatch(symbol, '1d', {
                    limit: SUPPORT_RESISTANCE_HISTORY_PAGE_SIZE,
                    endTime,
                    requireConfirmation: endTime === undefined,
                    signal,
                  }),
              );
            let candles: readonly Candle[];
            if (previous) {
              const batch = await fetchPage();
              if (!batch.confirmed || batch.candles.length === 0) {
                throw new Error('SNR source refresh is unavailable.');
              }
              candles = replaceCanonicalCandleSeriesSuffix(previous['1D'], batch.candles);
            } else {
              candles = await loadSupportResistanceHistory(fetchPage, controller.signal);
            }
            controller.signal.throwIfAborted();
            bySymbol[symbol] = {
              '1D': candles,
              '1W': aggregateSupportResistanceCandles(candles, '1W'),
              '1M': aggregateSupportResistanceCandles(candles, '1M'),
            };
          } catch {
            // Stale sources must not masquerade as a current SNR reading; the legend shows no data.
            delete bySymbol[symbol];
          }
        }),
      );
      running = false;
      if (!controller.signal.aborted) setState({ key, bySymbol: { ...bySymbol } });
    };
    void fetchSources();
    const timer = window.setInterval(() => void fetchSources(), 60_000);
    const handleVisibilityChange = () => {
      if (!document.hidden) void fetchSources();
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
