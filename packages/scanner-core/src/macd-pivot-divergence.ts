import {
  calculateMacdDivergenceSignals,
  calculateMacdSeries,
  type Candle,
} from './indicators.ts';
import {
  scannerMacdDivergenceColumn,
  type ScannerMacdDivergenceRequest,
} from './query.ts';
import { SCANNER_MAX_DAILY_BARS } from './slope.ts';

/**
 * The scanner deliberately uses the `macd-divergence` chart indicator's shipped settings, so a
 * hit here is the same event the chart badges. Keep in step with its `defaults` in `indicators.ts`.
 */
export const SCANNER_MACD_PIVOT_FAST_PERIOD = 12;
export const SCANNER_MACD_PIVOT_SLOW_PERIOD = 26;
export const SCANNER_MACD_PIVOT_SIGNAL_PERIOD = 9;
/** The indicator ships EMA for both the oscillator and its signal line. */
export const SCANNER_MACD_PIVOT_MA_TYPE = 'EMA' as const;
export const SCANNER_MACD_PIVOT_LEFT_BARS = 5;
export const SCANNER_MACD_PIVOT_RIGHT_BARS = 5;
export const SCANNER_MACD_PIVOT_MIN_LOOKBACK = 5;
export const SCANNER_MACD_PIVOT_MAX_LOOKBACK = 60;

/**
 * The slow EMA needs a long warm-up before the first usable MACD value, and the pair of pivots
 * behind a signal can sit a full `maxLookback` apart with pivot windows on either side.
 */
const MACD_PIVOT_WARMUP_BARS = 200;

export const SCANNER_MACD_PIVOT_DIVERGENCE_MINIMUM_BARS =
  SCANNER_MACD_PIVOT_SLOW_PERIOD +
  SCANNER_MACD_PIVOT_SIGNAL_PERIOD +
  SCANNER_MACD_PIVOT_MAX_LOOKBACK +
  SCANNER_MACD_PIVOT_LEFT_BARS +
  SCANNER_MACD_PIVOT_RIGHT_BARS;

export const SCANNER_MACD_PIVOT_DIVERGENCE_HISTORY_BARS = Math.min(
  SCANNER_MAX_DAILY_BARS,
  SCANNER_MACD_PIVOT_DIVERGENCE_MINIMUM_BARS + MACD_PIVOT_WARMUP_BARS,
);

export const requiredMacdPivotDivergenceBars = (
  requests: readonly ScannerMacdDivergenceRequest[],
): number => (requests.length === 0 ? 0 : SCANNER_MACD_PIVOT_DIVERGENCE_HISTORY_BARS);

/**
 * A divergence confirms `rightBars` after its pivot, which is the first bar it could be acted
 * on. Only that bar reports a signal, so "Buy signal now" means exactly what it says — the same
 * current-bar rule `latestMacdFourBarDivergenceValue` applies to the four-bar event.
 */
export const latestMacdPivotDivergenceValue = (candles: Candle[]): -1 | 0 | 1 => {
  const currentIndex = candles.length - 1;
  if (currentIndex < 0) return 0;

  const { macd } = calculateMacdSeries(
    candles.map((candle) => candle.close),
    SCANNER_MACD_PIVOT_FAST_PERIOD,
    SCANNER_MACD_PIVOT_SLOW_PERIOD,
    SCANNER_MACD_PIVOT_SIGNAL_PERIOD,
    SCANNER_MACD_PIVOT_MA_TYPE,
    SCANNER_MACD_PIVOT_MA_TYPE,
  );
  const latest = calculateMacdDivergenceSignals(
    candles,
    macd,
    SCANNER_MACD_PIVOT_LEFT_BARS,
    SCANNER_MACD_PIVOT_RIGHT_BARS,
    SCANNER_MACD_PIVOT_MIN_LOOKBACK,
    SCANNER_MACD_PIVOT_MAX_LOOKBACK,
  )
    .filter((signal) => signal.confirmedIndex === currentIndex)
    // Both a bullish and a bearish pivot can confirm on one bar; the later pivot is the event.
    .sort((first, second) => first.toIndex - second.toIndex)
    .at(-1);
  if (!latest) return 0;
  return latest.direction === 'bullish' ? 1 : -1;
};

/** Current-bar signal using the built-in chart indicator's shipped MACD divergence settings. */
export const scannerMacdPivotDivergenceValues = (
  candles: Candle[],
  request: ScannerMacdDivergenceRequest,
): Record<string, number> => {
  if (candles.length < SCANNER_MACD_PIVOT_DIVERGENCE_MINIMUM_BARS) return {};
  return {
    [scannerMacdDivergenceColumn(request.field, request.timeframe)]:
      latestMacdPivotDivergenceValue(candles),
  };
};
