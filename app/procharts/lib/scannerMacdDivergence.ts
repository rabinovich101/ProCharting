import type { Candle } from './indicators';
import {
  scannerMacdDivergenceColumn,
  type ScannerMacdDivergenceRequest,
  type ScannerRow,
} from './scanner';
import { SCANNER_MAX_DAILY_BARS } from './scannerSlope';
import {
  MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS,
  MACD_FOUR_BAR_DIVERGENCE_MINIMUM_BARS,
  calculateMacdFourBarHistogram,
  canonicalTwoHourCandleGroups,
  isMacdFourBarDivergenceCandleFresh,
  latestMacdFourBarDivergenceValue as latestSharedMacdFourBarDivergenceValue,
} from './strategy';

const CANONICAL_STOCK_SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9.^-]{0,29}$/;

/** Enough history for MACD warm-up plus several complete same-sign histogram waves. */
export const SCANNER_MACD_DIVERGENCE_HISTORY_BARS = Math.min(
  SCANNER_MAX_DAILY_BARS,
  MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS,
);
export const SCANNER_MACD_DIVERGENCE_MINIMUM_BARS = MACD_FOUR_BAR_DIVERGENCE_MINIMUM_BARS;

export const requiredMacdDivergenceBars = (
  requests: readonly ScannerMacdDivergenceRequest[],
): number => (requests.length === 0 ? 0 : SCANNER_MACD_DIVERGENCE_HISTORY_BARS);

/** TradingView displays `BRK.B`; the lake persists the canonical Yahoo key from `STOCK:BRK-B`. */
export const scannerMacdCanonicalStockSymbol = (
  row: Pick<ScannerRow, 'id' | 'symbol'>,
): string | null => {
  const idSymbol = row.id.startsWith('STOCK:') ? row.id.slice('STOCK:'.length) : '';
  const symbol = (idSymbol || row.symbol.replaceAll('.', '-')).trim().toUpperCase();
  return CANONICAL_STOCK_SYMBOL_PATTERN.test(symbol) ? symbol : null;
};

/** A uniformly old lake snapshot must not be presented as a current-bar signal. */
export const isScannerMacdCandleFresh = (
  timeframe: ScannerMacdDivergenceRequest['timeframe'],
  asOf: number,
  now = Date.now(),
): boolean => isMacdFourBarDivergenceCandleFresh(timeframe, asOf, now);

/**
 * The lake has canonical 1h and 4h stock candles but no native 2h series. Match the lake's
 * higher-hour convention by UTC-flooring settled, regular-session 1h candles. A singleton is
 * complete only at a normal US-session edge; any other missing partner fails closed.
 */
export const aggregateCanonicalTwoHourCandles = (candles: readonly Candle[]): Candle[] => {
  return canonicalTwoHourCandleGroups(candles).map(({ time, sources }) => {
    const first = sources[0]!;
    const last = sources.at(-1)!;
    return {
      time,
      open: first.open,
      high: Math.max(...sources.map((candle) => candle.high)),
      low: Math.min(...sources.map((candle) => candle.low)),
      close: last.close,
      volume: sources.reduce((sum, candle) => sum + candle.volume, 0),
    };
  });
};

/**
 * The event confirms on the bar where every rule first passes. Its chart marker can point to an
 * earlier price extreme, so scanner matching must read `confirmedIndex`, never `marker.index`.
 */
export const latestMacdFourBarDivergenceValue = (
  candles: Candle[],
  histogram: Array<number | null>,
): -1 | 0 | 1 => latestSharedMacdFourBarDivergenceValue(candles, histogram);

/** Current-bar signal using the built-in chart overlay's shipped MACD settings. */
export const scannerMacdDivergenceValues = (
  candles: Candle[],
  request: ScannerMacdDivergenceRequest,
): Record<string, number> => {
  if (candles.length < SCANNER_MACD_DIVERGENCE_MINIMUM_BARS) return {};
  const histogram = calculateMacdFourBarHistogram(candles.map((candle) => candle.close));
  return {
    [scannerMacdDivergenceColumn(request.field, request.timeframe)]:
      latestMacdFourBarDivergenceValue(candles, histogram),
  };
};
