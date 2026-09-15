import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import type { QuoteRequest } from '../../watchlist/api/watchlist-api';
import { fetchCandles } from '../api/chart-api';
import type { Candle, ChartStatus, Timeframe } from '../types/chart';

type CandleState = {
  candles: readonly Candle[];
  status: ChartStatus;
  /** True while a timeframe switch is in flight over candles already on screen. */
  pending: boolean;
};

const EMPTY: readonly Candle[] = [];

/**
 * Load one symbol's history for the selected timeframe, cancelling whatever the
 * previous timeframe still had in flight.
 *
 * A switch keeps the old candles on screen and marks them pending rather than
 * blanking the plot, so changing timeframe reads as a refinement, not a reload.
 */
export function useCandles(
  request: QuoteRequest | null,
  timeframe: Timeframe,
): CandleState & { reload: () => void } {
  const [state, setState] = useState<CandleState>({
    candles: EMPTY,
    status: request ? 'loading' : 'empty',
    pending: false,
  });
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((previous) => previous + 1), []);
  // Read without making the effect depend on what it writes.
  const candlesRef = useRef(state.candles);
  candlesRef.current = state.candles;

  const venue = request?.venue;
  const symbol = request?.symbol;
  useEffect(() => {
    if (!venue || !symbol) {
      setState({ candles: EMPTY, status: 'empty', pending: false });
      return;
    }
    let disposed = false;
    const controller = new AbortController();
    const held = candlesRef.current;
    setState({
      candles: held,
      status: held.length > 0 ? 'ready' : 'loading',
      pending: held.length > 0,
    });

    void (async (): Promise<void> => {
      try {
        const candles = await fetchCandles(
          { venue, symbol, interval: timeframe.interval, limit: timeframe.limit },
          controller.signal,
          Platform.OS === 'web' ? '' : undefined,
        );
        if (disposed || controller.signal.aborted) return;
        setState({
          candles,
          status: candles.length > 0 ? 'ready' : 'empty',
          pending: false,
        });
      } catch (error) {
        if (disposed || controller.signal.aborted) return;
        if (error instanceof Error && error.name === 'AbortError') return;
        // Stale candles under an error message would read as this timeframe's history.
        setState({ candles: EMPTY, status: 'error', pending: false });
      }
    })();

    return (): void => {
      disposed = true;
      controller.abort();
    };
  }, [venue, symbol, timeframe.interval, timeframe.limit, attempt]);

  return { ...state, reload };
}
