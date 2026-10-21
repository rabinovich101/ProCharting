import { useEffect, useMemo, useRef, useState } from 'react';

import { fetchMarketCandleBatch, type MarketCandleBatch } from '../services/market-data';
import type { Candle } from '../types/market';
import type { CandleRequestPool } from './candle-request-pool';

export interface BenchmarkRequest {
  timeframe: string;
  /** The pane's oldest bar. The benchmark pages back until it covers it. */
  oldestTime: number;
  refreshNonce: number;
}

interface BenchmarkSeries {
  candles: readonly Candle[];
  /** The feed has no older page: it answered empty, or the page did not move back. */
  isExhausted: boolean;
}

const PAGE_SIZE = 1000;
/** A runaway guard per pass; the next history backfill or refresh resumes from the loaded bars. */
const MAX_PAGES_PER_PASS = 40;
const REFRESH_INTERVAL_MS = 60_000;

const EMPTY_SERIES: Record<string, BenchmarkSeries> = {};

/** One benchmark series per timeframe and pane refresh, so an explicit refresh refetches it. */
export const getBenchmarkSeriesKey = (timeframe: string, refreshNonce: number) =>
  `${timeframe}\u0000${refreshNonce}`;

/**
 * A benchmark symbol's bars at each requested timeframe, for indicators that compare the chart
 * against it (Persons Market Catcher). Loaded series survive the request changing as the pane
 * backfills history, so the indicator never blanks while older benchmark pages arrive; requests
 * share fetches with the panes through the request pool. A failed page keeps what already loaded.
 */
export function useBenchmarkCandles(
  symbol: string,
  requests: readonly BenchmarkRequest[],
  pool: CandleRequestPool<MarketCandleBatch>,
): Record<string, readonly Candle[]> {
  // One entry per series, holding the oldest bar any pane on it needs.
  const coverage = new Map<string, BenchmarkRequest>();
  requests.forEach((request) => {
    const seriesKey = getBenchmarkSeriesKey(request.timeframe, request.refreshNonce);
    const current = coverage.get(seriesKey);
    if (!current || request.oldestTime < current.oldestTime) coverage.set(seriesKey, request);
  });
  const key = JSON.stringify({ symbol, requests: Array.from(coverage.entries()) });

  const [seriesByKey, setSeriesByKey] = useState<Record<string, BenchmarkSeries>>(EMPTY_SERIES);
  const seriesByKeyRef = useRef(seriesByKey);

  useEffect(() => {
    // Built locally from the typed requests above, never read from storage or the network.
    const active = JSON.parse(key) as { symbol: string; requests: Array<[string, BenchmarkRequest]> };
    const activeKeys = new Set(active.requests.map(([seriesKey]) => seriesKey));
    // Series no pane asks for any more are dropped with the next stored page rather than kept
    // for a pane that may return; until then nothing reads them.
    seriesByKeyRef.current = Object.fromEntries(
      Object.entries(seriesByKeyRef.current).filter(([seriesKey]) => activeKeys.has(seriesKey)),
    );
    if (active.requests.length === 0) return;

    const controller = new AbortController();
    let running = false;

    const store = (seriesKey: string, series: BenchmarkSeries) => {
      if (controller.signal.aborted) return;
      seriesByKeyRef.current = { ...seriesByKeyRef.current, [seriesKey]: series };
      setSeriesByKey(seriesByKeyRef.current);
    };

    const fetchPage = (timeframe: string, endTime?: number) =>
      pool.acquire(
        `${active.symbol}\u0000${timeframe}\u0000benchmark\u0000${endTime ?? 'latest'}`,
        controller.signal,
        (signal) => fetchMarketCandleBatch(active.symbol, timeframe, { limit: PAGE_SIZE, endTime, signal }),
      );

    const coverOldestBar = async (seriesKey: string, request: BenchmarkRequest) => {
      let series = seriesByKeyRef.current[seriesKey];
      if (!series) {
        const batch = await fetchPage(request.timeframe);
        series = { candles: batch.candles, isExhausted: batch.candles.length === 0 };
        store(seriesKey, series);
      }

      for (let page = 0; page < MAX_PAGES_PER_PASS; page += 1) {
        const first = series.candles[0];
        if (!first || series.isExhausted || first.time <= request.oldestTime) return;
        const batch = await fetchPage(request.timeframe, first.time - 1);
        const older = batch.candles.filter((candle) => candle.time < first.time);
        series = { candles: [...older, ...series.candles], isExhausted: older.length === 0 };
        store(seriesKey, series);
      }
    };

    const refreshTail = async (seriesKey: string, request: BenchmarkRequest) => {
      const series = seriesByKeyRef.current[seriesKey];
      if (!series) return;
      const batch = await fetchPage(request.timeframe);
      const oldest = batch.candles[0]?.time;
      if (oldest === undefined) return;
      store(seriesKey, {
        ...series,
        candles: [...series.candles.filter((candle) => candle.time < oldest), ...batch.candles],
      });
    };

    const run = async (shouldRefreshTail: boolean) => {
      if (running || document.hidden) return;
      running = true;
      await Promise.all(
        active.requests.map(async ([seriesKey, request]) => {
          try {
            if (shouldRefreshTail) await refreshTail(seriesKey, request);
            await coverOldestBar(seriesKey, request);
          } catch {
            // What already arrived stays: those bars are still right, and dropping them would
            // blank the indicator until the next pass.
          }
        }),
      );
      running = false;
    };

    void run(false);
    const timer = window.setInterval(() => void run(true), REFRESH_INTERVAL_MS);
    const handleVisibilityChange = () => {
      if (!document.hidden) void run(true);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [key, pool]);

  return useMemo(() => {
    const candlesByKey: Record<string, readonly Candle[]> = {};
    Object.entries(seriesByKey).forEach(([seriesKey, series]) => {
      candlesByKey[seriesKey] = series.candles;
    });
    return candlesByKey;
  }, [seriesByKey]);
}
