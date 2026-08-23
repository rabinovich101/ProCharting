import {
  calculateMacdFourBarDivergenceSignals,
  calculateMacdSeries,
  getIndicatorDefinition,
  type Candle,
} from './indicators';
import { scannerMacdDivergenceColumn, type ScannerMacdDivergenceRequest } from './scanner';
import { SCANNER_MAX_DAILY_BARS } from './scannerSlope';

const definition = getIndicatorDefinition('macd-four-bar-divergence');
const defaults = definition.defaults;

/** Enough history for MACD warm-up plus several complete same-sign histogram waves. */
export const SCANNER_MACD_DIVERGENCE_HISTORY_BARS = Math.min(SCANNER_MAX_DAILY_BARS, 250);

export const requiredMacdDivergenceBars = (
  requests: readonly ScannerMacdDivergenceRequest[],
): number => (requests.length === 0 ? 0 : SCANNER_MACD_DIVERGENCE_HISTORY_BARS);

/**
 * The event confirms on the bar where every rule first passes. Its chart marker can point to an
 * earlier price extreme, so scanner matching must read `confirmedIndex`, never `marker.index`.
 */
export const latestMacdFourBarDivergenceValue = (
  candles: Candle[],
  histogram: Array<number | null>,
): -1 | 0 | 1 => {
  const currentIndex = Math.min(candles.length, histogram.length) - 1;
  if (currentIndex < 0) return 0;
  const signals = calculateMacdFourBarDivergenceSignals(candles, histogram);
  const latest = signals[signals.length - 1];
  if (!latest || latest.confirmedIndex !== currentIndex) return 0;
  return latest.direction === 'bullish' ? 1 : -1;
};

/** Current-bar signal using the built-in chart overlay's shipped MACD settings. */
export const scannerMacdDivergenceValues = (
  candles: Candle[],
  request: ScannerMacdDivergenceRequest,
): Record<string, number> => {
  const fastPeriod = defaults.fastPeriod ?? 12;
  const slowPeriod = defaults.slowPeriod ?? 26;
  const signalPeriod = defaults.signalPeriod ?? 9;
  const minimumBars = slowPeriod + signalPeriod + 9;
  if (candles.length < minimumBars) return {};

  const values = candles.map((candle) => candle.close);
  const { histogram } = calculateMacdSeries(
    values,
    fastPeriod,
    slowPeriod,
    signalPeriod,
    defaults.oscillatorMaType ?? 'EMA',
    defaults.signalMaType ?? 'EMA',
  );
  return {
    [scannerMacdDivergenceColumn(request.timeframe)]: latestMacdFourBarDivergenceValue(
      candles,
      histogram,
    ),
  };
};
