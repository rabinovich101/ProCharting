import { useEffect, useMemo, useRef, useState } from 'react';

import { fetchMarketCandleBatch, type MarketCandleBatch } from '../services/market-data';
import type { Candle } from '../types/market';
import type { CandleRequestPool } from './candle-request-pool';

export interface BenchmarkRequest {
  timeframe: string;
  /** The pane's oldest bar. The benchmark pages back until it covers it. */
  oldestTime: number;
  /** The pane's newest bar. A benchmark tail older than it is refreshed at once. */
  newestTime: number;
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
 *
 * The tail follows the pane: a new pane bar past the benchmark's newest refreshes it at once, so
 * an intraday pane's live bar does not wait for the 60s poll. That poll still updates the
 * benchmark's forming bar.
 */
export function useBenchmarkCandles(
  symbol: string,
  requests: readonly BenchmarkRequest[],
  pool: CandleRequestPool<MarketCandleBatch>,
): Record<string, readonly Candle[]> {
  // One entry per series, holding the oldest bar any pane on it needs. The newest bar is kept
  // apart: in the effect key it would restart the fetch loop on every live bar.
  const coverage = new Map<string, Omit<BenchmarkRequest, 'newestTime'>>();
  const newestTimes: Record<string, number> = {};
  requests.forEach(({ newestTime, ...request }) => {
    const seriesKey = getBenchmarkSeriesKey(request.timeframe, request.refreshNonce);
    const current = coverage.get(seriesKey);
    if (!current || request.oldestTime < current.oldestTime) coverage.set(seriesKey, request);
    newestTimes[seriesKey] = Math.max(newestTimes[seriesKey] ?? newestTime, newestTime);
  });
  const key = JSON.stringify({ symbol, requests: Array.from(coverage.entries()) });
  const newestKey = JSON.stringify(newestTimes);

  const [seriesByKey, setSeriesByKey] = useState<Record<string, BenchmarkSeries>>(EMPTY_SERIES);
  const seriesByKeyRef = useRef(seriesByKey);
  const newestTimesRef = useRef<Record<string, number>>({});
  const runRef = useRef<(() => void) | null>(null);

  // Declared before the fetch loop's effect so a render that changes both hands the loop the
  // newest bars before its first pass.
  useEffect(() => {
    newestTimesRef.current = JSON.parse(newestKey) as Record<string, number>;
    runRef.current?.();
  }, [newestKey]);

  useEffect(() => {
    // Built locally from the typed requests above, never read from storage or the network.
    const active = JSON.parse(key) as {
      symbol: string;
      requests: Array<[string, Omit<BenchmarkRequest, 'newestTime'>]>;
    };
    const activeKeys = new Set(active.requests.map(([seriesKey]) => seriesKey));
    // Series no pane asks for any more are dropped with the next stored page rather than kept
    // for a pane that may return; until then nothing reads them.
    seriesByKeyRef.current = Object.fromEntries(
      Object.entries(seriesByKeyRef.current).filter(([seriesKey]) => activeKeys.has(seriesKey)),
    );
    if (active.requests.length === 0) return;

    const controller = new AbortController();
    let running = false;
    let isRerunQueued = false;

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

    const coverOldestBar = async (seriesKey: string, request: Omit<BenchmarkRequest, 'newestTime'>) => {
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

    const refreshTail = async (seriesKey: string, request: Omit<BenchmarkRequest, 'newestTime'>) => {
      const series = seriesByKeyRef.current[seriesKey];
      if (!series) return;
      const batch = await fetchPage(request.timeframe);
      const oldest = batch.candles[0]?.time;
      if (oldest === undefined) return;
      const newestHeld = series.candles[series.candles.length - 1]?.time;
      // A page that starts after the held bars end (a long sleep on a short timeframe) would
      // leave a hole no backward pass reaches, so start over from it and page back again.
      const hasGap = newestHeld !== undefined && newestHeld < oldest;
      store(
        seriesKey,
        hasGap
          ? { candles: batch.candles, isExhausted: false }
          : {
              candles: [...series.candles.filter((candle) => candle.time < oldest), ...batch.candles],
              isExhausted: series.isExhausted,
            },
      );
    };

    const run = async (shouldRefreshTail: boolean) => {
      if (document.hidden) return;
      if (running) {
        isRerunQueued = true;
        return;
      }
      running = true;
      await Promise.all(
        active.requests.map(async ([seriesKey, request]) => {
          try {
            const newestHeld = seriesByKeyRef.current[seriesKey]?.candles.at(-1)?.time;
            const isBehindPane =
              newestHeld !== undefined && newestHeld < (newestTimesRef.current[seriesKey] ?? -Infinity);
            if (shouldRefreshTail || isBehindPane) await refreshTail(seriesKey, request);
            await coverOldestBar(seriesKey, request);
          } catch {
            // What already arrived stays: those bars are still right, and dropping them would
            // blank the indicator until the next pass.
          }
        }),
      );
      running = false;
      if (isRerunQueued && !controller.signal.aborted) {
        isRerunQueued = false;
        void run(false);
      }
    };

    runRef.current = () => void run(false);
    void run(false);
    const timer = window.setInterval(() => void run(true), REFRESH_INTERVAL_MS);
    const handleVisibilityChange = () => {
      if (!document.hidden) void run(true);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      runRef.current = null;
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
