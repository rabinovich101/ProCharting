import { exponentialMovingAverageValues, simpleMovingAverageValues } from './indicators.ts';
import { scannerSlopeColumn, type ScannerSlopeRequest } from './query.ts';

/**
 * The maths behind a slope condition: an average now and the same average N bars back,
 * both rebuilt from the same daily closes. Kept apart from the bar store so it stays a pure
 * function, and computed with the very functions the chart draws its SMA and EMA with.
 */

/**
 * The EMA has no finite window, so it is seeded this many lengths before the oldest value a
 * scan reads. Whatever seed error survives that decays again between the two ends of the
 * slope, which is the only thing the comparison looks at.
 */
const EMA_BURN_IN_LENGTHS = 3;
export const SCANNER_MAX_DAILY_BARS = 1_300;

/** The daily closes one set of slope requests needs, longest request wins. */
export const requiredDailyBars = (requests: readonly ScannerSlopeRequest[]): number =>
  requests.reduce((bars, request) => {
    const length = Number(request.length) || 1;
    const window = request.field === 'ema' ? length * EMA_BURN_IN_LENGTHS : length;
    return Math.max(bars, Math.min(SCANNER_MAX_DAILY_BARS, window + request.lookback + 5));
  }, 0);

/** The average now and `lookback` bars back, under the filter's synthetic column keys. */
export const scannerSlopeValues = (
  closes: readonly number[],
  request: ScannerSlopeRequest,
): Record<string, number> => {
  const length = Number(request.length);
  if (!Number.isInteger(length) || length < 1 || closes.length < length + request.lookback) {
    return {};
  }
  const series =
    request.field === 'sma'
      ? simpleMovingAverageValues([...closes], length)
      : exponentialMovingAverageValues([...closes], length);
  const current = series[series.length - 1];
  const past = series[series.length - 1 - request.lookback];
  const values: Record<string, number> = {};
  if (typeof current === 'number') {
    values[scannerSlopeColumn(request.field, request.length, 0)] = current;
  }
  if (typeof past === 'number') {
    values[scannerSlopeColumn(request.field, request.length, request.lookback)] = past;
  }
  return values;
};
