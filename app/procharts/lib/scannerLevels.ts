import { calculatePivotPointsFromSeries } from './indicators';
import { scannerLevelColumn, type ScannerLevelRequest } from './scanner';
import { SCANNER_MAX_DAILY_BARS } from './scannerSlope';

/**
 * The maths behind the S/R Breaks levels: the most recent confirmed pivot high and pivot low
 * of the daily bars. Kept apart from the bar store so it stays a pure function, and computed
 * with the very pivot rule the chart's `sr-breaks` indicator draws its levels with.
 */

/**
 * A pivot needs its own window either side plus the bar that confirms it. Six windows of
 * history is enough that a confirmed pivot exists for all but the youngest listings, and
 * still far short of the cap: the 15/15 default asks for 196 daily bars.
 */
const LEVEL_WINDOWS = 6;

/** The daily bars one set of level requests needs, widest geometry wins. */
export const requiredLevelBars = (requests: readonly ScannerLevelRequest[]): number =>
  requests.reduce((bars, request) => {
    const window = (request.leftBars + request.rightBars + 1) * LEVEL_WINDOWS + 10;
    return Math.max(bars, Math.min(SCANNER_MAX_DAILY_BARS, window));
  }, 0);

/**
 * The level a trader can see right now, under the request's synthetic column keys.
 *
 * Pine reads the levels as `fixnan(pivothigh(left, right)[1])`: a pivot at bar p is only
 * knowable at p + right, and the [1] delays it one bar further. So the level in force at the
 * last bar is the most recent pivot with `p + right + 1 <= last`, which drops the newest
 * pivot the search can still find. Matching that lag is what keeps the scanner and the chart
 * from ever quoting different levels.
 */
export const scannerLevelValues = (
  highs: readonly number[],
  lows: readonly number[],
  request: ScannerLevelRequest,
): Record<string, number> => {
  const lastIndex = highs.length - 1;
  if (lastIndex < request.leftBars + request.rightBars + 1) return {};
  const pivots = calculatePivotPointsFromSeries(highs, lows, request.leftBars, request.rightBars);
  const knownNow = (candidates: ReadonlyArray<{ index: number; price: number }>) => {
    for (let index = candidates.length - 1; index >= 0; index -= 1) {
      const pivot = candidates[index];
      if (pivot.index + request.rightBars + 1 <= lastIndex) return pivot.price;
    }
    return undefined;
  };

  const values: Record<string, number> = {};
  const resistance = knownNow(pivots.highs);
  const support = knownNow(pivots.lows);
  const column = (field: 'srResistanceDistance' | 'srSupportDistance') =>
    scannerLevelColumn(field, request.leftBars, request.rightBars, request.timeframe);
  if (resistance !== undefined) values[column('srResistanceDistance')] = resistance;
  if (support !== undefined) values[column('srSupportDistance')] = support;
  return values;
};
